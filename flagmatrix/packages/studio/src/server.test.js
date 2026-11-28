import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { createStudio } from "./server.js";
import { FakeEngine, MemoryHistory, fakeConfig, fakeLib, sampleFlow, sampleMatrix, startFakeFlagsmith } from "./dev/fakes.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (url, method = "GET", body, headers = {}) =>
  fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

let flagsmith;
before(async () => { flagsmith = await startFakeFlagsmith({ token: "good-token" }); });
after(async () => { await flagsmith.close(); });

const ymlApp = (over = {}) => ({
  id: "shop", name: "Acme Shop", url: "http://shop:3000", flagsmith: { environmentKey: "CLIENTKEY123", environmentId: 7, browserApiUrl: "http://localhost:8000/api/v1" },
  generate: { features: [], mobile: true }, flows: [sampleFlow()], ...over,
});

/** Run fn against a fresh Studio with fake engine + fake Flagsmith. */
async function withStudio(opts, fn) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "fm-studio-"));
  const engine = opts.engine ?? new FakeEngine();
  const config = fakeConfig({ apiUrl: opts.apiUrl ?? flagsmith.url, token: "token" in opts ? opts.token : "good-token", apps: opts.apps ?? [], dataDir, publicUrl: opts.publicUrl, studioToken: opts.studioToken });
  const server = createStudio({ config, lib: fakeLib(), engine, history: new MemoryHistory(), debounceMs: 60, ...(opts.studio ?? {}) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try { await fn({ url, engine, dataDir, server }); }
  finally { engine.release(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}

async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await sleep(20); }
}

// ---- setup status ---------------------------------------------------------------------------

test("setup: missing token tells the user which variable to set", async () => {
  await withStudio({ token: undefined }, async ({ url }) => {
    const s = await (await fetch(`${url}/api/setup`)).json();
    assert.equal(s.flagsmith.status, "missing_token");
    assert.equal(s.flagsmith.tokenConfigured, false);
    assert.match(s.flagsmith.message, /FLAGSMITH_ADMIN_TOKEN/);
    assert.equal(s.shim.ok, false);
    assert.deepEqual(s.apps, []);
    const projects = await fetch(`${url}/api/flagsmith/projects`);
    assert.equal(projects.status, 400);
    assert.equal((await projects.json()).error, "missing_token");
  });
});

test("setup: wrong token is 'unauthorized', closed port is 'unreachable', good token is 'ok'", async () => {
  await withStudio({ token: "nope" }, async ({ url }) => {
    const s = await (await fetch(`${url}/api/setup`)).json();
    assert.equal(s.flagsmith.status, "unauthorized");
    assert.match(s.flagsmith.message, /rejected the admin token/);
  });
  await withStudio({ apiUrl: "http://127.0.0.1:1/api/v1" }, async ({ url }) => {
    const s = await (await fetch(`${url}/api/setup`)).json();
    assert.equal(s.flagsmith.status, "unreachable");
    assert.match(s.flagsmith.message, /Can't reach Flagsmith at http:\/\/127\.0\.0\.1:1\/api\/v1/);
  });
  await withStudio({}, async ({ url }) => {
    const s = await (await fetch(`${url}/api/setup`)).json();
    assert.equal(s.flagsmith.status, "ok");
    assert.deepEqual(s.flagsmith.organisations, ["Acme"]);
  });
});

// ---- onboarding: create an app, flow, matrix, run ---------------------------------------------

test("onboarding: pick project and environment, create the app, add a flow, generate, review, run, history", async () => {
  await withStudio({}, async ({ url, engine, dataDir }) => {
    const { projects } = await (await fetch(`${url}/api/flagsmith/projects`)).json();
    assert.deepEqual(projects.map((p) => p.name), ["Acme Shop"]);
    const { environments } = await (await fetch(`${url}/api/flagsmith/projects/${projects[0].id}/environments`)).json();
    assert.equal(environments[0].apiKey, "CLIENTKEY123");

    const created = await json(`${url}/api/apps`, "POST", {
      name: "Acme Shop", url: "http://shop:3000/", integration: "server",
      flagsmith: { projectId: projects[0].id, projectName: "Acme Shop", environmentId: environments[0].id, environmentName: "Development", environmentKey: environments[0].apiKey },
    });
    assert.equal(created.status, 201);
    const detail = await created.json();
    assert.equal(detail.app.id, "acme-shop");
    assert.equal(detail.app.url, "http://shop:3000");
    assert.equal(detail.app.managed, false);
    assert.equal(detail.matrix, null);
    assert.equal(detail.catalog.experiments[0].name, "Checkout flow A/B/C");
    assert.equal(detail.catalog.segments.find((s) => s.name === "Free metro users").plainEnglish, "plan is free and city tier is metro");

    // generating before there is a flow is a friendly error
    const early = await json(`${url}/api/apps/acme-shop/matrix/generate`, "POST", {});
    assert.equal(early.status, 400);
    assert.equal((await early.json()).error, "no_flow");

    const withFlow = await (await json(`${url}/api/apps/acme-shop`, "PUT", { flows: [sampleFlow()] })).json();
    assert.equal(withFlow.settings.flows.length, 1);

    const generated = await (await json(`${url}/api/apps/acme-shop/matrix/generate`, "POST", {})).json();
    assert.deepEqual(generated.notes, ["Forced checkout_flow because it is in a running experiment."]);
    assert.equal(generated.flows[0].summary, "Open the home page → Add to cart → Checkout → Place order → Order confirmed");
    assert.equal(generated.plan.totalCombinations, 18);
    assert.ok(generated.plan.count < 18);
    const tile = generated.plan.tiles.find((t) => t.who === "Free plan users in metro cities" && t.flags.some((f) => f.variant === "Express sheet"));
    assert.match(tile.sentence, /^Free plan users in metro cities · Express sheet checkout/);
    assert.equal(JSON.parse(await readFile(path.join(dataDir, "matrices", "acme-shop.json"), "utf8")).name, "Acme Shop");

    // run: 202 + runId, events on the socket, saved to history
    const ws = new WebSocket(url.replace("http", "ws") + "/ws");
    const events = [];
    ws.on("message", (d) => events.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.on("open", r));
    const res = await json(`${url}/api/apps/acme-shop/runs`, "POST", { flowId: "checkout" });
    assert.equal(res.status, 202);
    const { runId } = await res.json();
    assert.equal(runId, "run1");
    const hist = await waitFor(async () => { const h = (await (await fetch(`${url}/api/apps/acme-shop/runs`)).json()).runs; return h.length ? h : null; });
    assert.equal(hist[0].runId, "run1");
    assert.equal(hist[0].summary.failed, 1);
    assert.equal(hist[0].failingTiles[0].caption, "Loyalty upsell bar covers the Place order button.");
    assert.ok(events.some((e) => e.type === "run_started" && e.appId === "acme-shop"));
    assert.ok(events.some((e) => e.type === "run_finished" && e.runId === runId));
    ws.close();

    // the engine received this app's URL, environment key and admin credentials
    const call = engine.runs[0];
    assert.equal(call.matrix.app.baseUrl, "http://shop:3000");
    assert.equal(call.matrix.flagsmith.environmentKey, "CLIENTKEY123");
    assert.deepEqual(call.options.admin, { apiUrl: flagsmith.url, token: "good-token" });
    assert.equal(call.options.flowId, "checkout");

    const full = await (await fetch(`${url}/api/apps/acme-shop/runs/run1`)).json();
    assert.equal(full.report.experimentImpacts[0].severity, "invalidates");
    assert.equal((await fetch(`${url}/api/apps/acme-shop/runs/nope`)).status, 404);
  });
});

test("apps: invalid input is rejected, duplicates conflict, studio apps can be deleted", async () => {
  await withStudio({}, async ({ url }) => {
    const bad = await json(`${url}/api/apps`, "POST", { name: "X", url: "shop:3000", flagsmith: { environmentKey: "k" } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).message, /must start with http/);
    const body = { name: "Shop", url: "http://shop", flagsmith: { environmentKey: "k" } };
    assert.equal((await json(`${url}/api/apps`, "POST", body)).status, 201);
    assert.equal((await json(`${url}/api/apps`, "POST", body)).status, 409);
    assert.equal((await json(`${url}/api/apps/shop`, "DELETE")).status, 200);
    assert.equal((await fetch(`${url}/api/apps/shop`)).status, 404);
  });
});

test("matrix: PUT validates and saves", async () => {
  await withStudio({}, async ({ url }) => {
    await json(`${url}/api/apps`, "POST", { name: "Shop", url: "http://shop", flagsmith: { environmentKey: "CLIENTKEY123" } });
    assert.equal((await json(`${url}/api/apps/shop/matrix`, "PUT", { matrix: { nope: 1 } })).status, 400);
    const ok = await json(`${url}/api/apps/shop/matrix`, "PUT", { matrix: sampleMatrix() });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).plan.count > 0, true);
  });
});

// ---- yml apps are read-only ----------------------------------------------------------------------

test("apps from flagmatrix.yml are listed as managed and cannot be edited or deleted", async () => {
  await withStudio({ apps: [ymlApp()] }, async ({ url, dataDir }) => {
    const list = await (await fetch(`${url}/api/apps`)).json();
    assert.equal(list.apps[0].managed, true);
    assert.equal(list.apps[0].source, "yml");
    const put = await json(`${url}/api/apps/shop`, "PUT", { name: "Renamed" });
    assert.equal(put.status, 409);
    assert.match((await put.json()).message, /managed in flagmatrix\.yml/);
    assert.equal((await json(`${url}/api/apps/shop`, "DELETE")).status, 409);
    // a yml app without a matrix file may still generate (saved to the data dir)
    const gen = await json(`${url}/api/apps/shop/matrix/generate`, "POST", {});
    assert.equal(gen.status, 200);
    assert.ok(JSON.parse(await readFile(path.join(dataDir, "matrices", "shop.json"), "utf8")).dimensions.length);
  });
  // a yml app that points at a matrix file is read-only
  const dataDir = await mkdtemp(path.join(tmpdir(), "fm-mx-"));
  const file = path.join(dataDir, "shop.matrix.json");
  await writeFile(file, JSON.stringify(sampleMatrix()));
  await withStudio({ apps: [ymlApp({ matrixPath: file })] }, async ({ url }) => {
    const d = await (await fetch(`${url}/api/apps/shop`)).json();
    assert.ok(d.plan.count > 0);
    assert.equal((await json(`${url}/api/apps/shop/matrix/generate`, "POST", {})).status, 409);
    assert.equal((await json(`${url}/api/apps/shop/matrix`, "PUT", { matrix: sampleMatrix() })).status, 409);
  });
});

test("a yml app that names its environment is resolved through the admin API", async () => {
  const app = ymlApp({ flagsmith: { project: "Acme Shop", environment: "Development", browserApiUrl: "http://localhost:8000/api/v1" } });
  await withStudio({ apps: [app] }, async ({ url }) => {
    const d = await (await fetch(`${url}/api/apps/shop`)).json();
    assert.equal(d.environment.key, "CLIENTKEY123");
    assert.equal(d.catalog.features[0].name, "checkout_flow");
  });
});

// ---- runs: single flight, sync CI entry ----------------------------------------------------------

test("POST /api/run (CI) waits for an in-flight run instead of failing with busy", async () => {
  const engine = new FakeEngine(); engine.hold();
  await withStudio({ apps: [ymlApp()], engine }, async ({ url }) => {
    await json(`${url}/api/apps/shop/matrix/generate`, "POST", {});
    assert.equal((await json(`${url}/api/apps/shop/runs`, "POST", {})).status, 202);
    const ci = json(`${url}/api/run`, "POST", { app: "shop" });
    await new Promise((r) => setTimeout(r, 300));
    engine.release();
    const res = await ci;
    assert.equal(res.status, 200);
    assert.ok((await res.json()).report);
    assert.equal(engine.runs.length, 2);
  });
});

test("a second run while one is in progress gets 409 busy with a friendly message", async () => {
  const engine = new FakeEngine(); engine.hold();
  await withStudio({ apps: [ymlApp()], engine }, async ({ url }) => {
    await json(`${url}/api/apps/shop/matrix/generate`, "POST", {});
    assert.equal((await json(`${url}/api/apps/shop/runs`, "POST", {})).status, 202);
    const second = await json(`${url}/api/apps/shop/runs`, "POST", {});
    assert.equal(second.status, 409);
    const body = await second.json();
    assert.equal(body.error, "busy");
    assert.match(body.message, /already in progress/);
    assert.equal((await (await fetch(`${url}/api/state`)).json()).running, true);
    engine.release();
    await waitFor(async () => !(await (await fetch(`${url}/api/state`)).json()).running);
    assert.equal((await json(`${url}/api/apps/shop/runs`, "POST", {})).status, 202);
  });
});

test("a configured app with flows but no versions yet generates them from Flagsmith on first run", async () => {
  await withStudio({ apps: [ymlApp()] }, async ({ url }) => {
    const res = await json(`${url}/api/apps/shop/runs`, "POST", {});
    assert.equal(res.status, 202);
  });
});

test("running an app with no versions and no flow explains what to do", async () => {
  await withStudio({ apps: [{ ...ymlApp(), flows: [] }] }, async ({ url }) => {
    const res = await json(`${url}/api/apps/shop/runs`, "POST", {});
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "no_matrix");
  });
});

test("POST /api/run is synchronous for CI: returns the report and saves it to history", async () => {
  await withStudio({ apps: [ymlApp()] }, async ({ url }) => {
    await json(`${url}/api/apps/shop/matrix/generate`, "POST", {});
    const res = await json(`${url}/api/run`, "POST", { app: "shop", flowId: "checkout" });
    assert.equal(res.status, 200);
    const { report } = await res.json();
    assert.equal(report.summary.failed, 1);
    assert.equal((await (await fetch(`${url}/api/apps/shop/runs`)).json()).runs.length, 1);
    assert.equal((await json(`${url}/api/run`, "POST", { app: "nope" })).status, 404);
    assert.equal((await json(`${url}/api/run`, "POST", { app: "shop", flowId: "nope" })).status, 400);
  });
});

// ---- webhook -------------------------------------------------------------------------------------

const sign = (body, secret) => createHmac("sha256", secret).update(body).digest("hex");
const flagEvent = (name, environment = { id: 7, api_key: "CLIENTKEY123", name: "Development" }) =>
  ({ event_type: "FLAG_UPDATED", data: { new_state: { feature: { name }, environment } } });
const hook = (url, payload, secret) => {
  const body = JSON.stringify(payload);
  return fetch(`${url}/api/flagsmith-webhook`, { method: "POST", headers: secret ? { "x-flagsmith-signature": sign(body, secret) } : {}, body });
};
const twoApps = () => [
  ymlApp(),
  ymlApp({ id: "blog", name: "Blog", url: "http://blog:3001", flagsmith: { environmentKey: "BLOGKEY", environmentId: 9 } }),
];
async function prepared(url, ids = ["shop"]) { for (const id of ids) await json(`${url}/api/apps/${id}/matrix/generate`, "POST", {}); }

test("webhook: signature is checked when a secret is configured", async () => {
  await withStudio({ apps: [ymlApp()], studio: { webhookSecret: "s3cret" } }, async ({ url, engine }) => {
    await prepared(url);
    assert.equal((await hook(url, flagEvent("a"))).status, 401);
    assert.equal((await hook(url, flagEvent("a"), "wrong")).status, 401);
    await sleep(200);
    assert.equal(engine.runs.length, 0);
    assert.equal((await hook(url, flagEvent("a"), "s3cret")).status, 202);
    await waitFor(() => engine.runs.length === 1);
    const st = await (await fetch(`${url}/api/webhook-status`)).json();
    assert.equal(st.count, 1);
    assert.equal(st.lastSummary, "a changed in Development");
  });
});

test("webhook: with no secret registered, unsigned events are accepted", async () => {
  await withStudio({ apps: [ymlApp()] }, async ({ url, engine }) => {
    await prepared(url);
    assert.equal((await hook(url, flagEvent("a"))).status, 202);
    await waitFor(() => engine.runs.length === 1);
  });
});

test("webhook: bursts are debounced into one run, announced on the socket, reusing the last run's settings", async () => {
  await withStudio({ apps: [ymlApp()], studio: { debounceMs: 500 } }, async ({ url, engine }) => {
    await prepared(url);
    await json(`${url}/api/apps/shop/runs`, "POST", { strategy: "exhaustive", mobile: false });
    await waitFor(() => engine.runs.length === 1 && !engine.holding);
    await waitFor(async () => !(await (await fetch(`${url}/api/state`)).json()).running);
    const ws = new WebSocket(url.replace("http", "ws") + "/ws");
    const messages = [];
    ws.on("message", (d) => messages.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.on("open", r));
    for (const n of ["f1", "f2", "f3"]) { await hook(url, flagEvent(n)); await sleep(20); }
    await waitFor(() => engine.runs.length === 2, 4000);
    await sleep(700);
    ws.close();
    assert.equal(engine.runs.length, 2);
    assert.equal(engine.runs[1].matrix.strategy.mode, "exhaustive");
    assert.deepEqual(engine.runs[1].matrix.extraTiles, []);
    const change = messages.find((m) => m.type === "flagsmith_change");
    assert.ok(change && /f1.*f3/.test(change.summary) && change.apps[0] === "shop", JSON.stringify(messages));
  });
});

test("webhook: while a run is in progress, changes queue exactly one re-run", async () => {
  const engine = new FakeEngine(); engine.hold();
  await withStudio({ apps: [ymlApp()], engine }, async ({ url }) => {
    await prepared(url);
    await json(`${url}/api/apps/shop/runs`, "POST", {});
    for (const n of ["b", "c", "d"]) { await hook(url, flagEvent(n)); await sleep(100); }
    await sleep(150);
    assert.equal(engine.runs.length, 1);
    assert.equal((await (await fetch(`${url}/api/webhook-status`)).json()).pendingRerun, true);
    engine.release();
    await waitFor(() => engine.runs.length === 2);
    await sleep(300);
    assert.equal(engine.runs.length, 2);
  });
});

test("webhook: attributed to the app whose environment id or key matches, else the last app run", async () => {
  await withStudio({ apps: twoApps() }, async ({ url, engine }) => {
    await prepared(url, ["shop", "blog"]);
    await json(`${url}/api/apps/shop/runs`, "POST", {});
    await waitFor(() => engine.runs.length === 1);
    await waitFor(async () => !(await (await fetch(`${url}/api/state`)).json()).running);
    await hook(url, flagEvent("x", { id: 9, name: "Prod" })); // blog by environment id
    await waitFor(() => engine.runs.length === 2);
    assert.equal(engine.runs[1].matrix.app.baseUrl, "http://blog:3001");
    assert.equal(engine.runs[1].options.environmentKey, "BLOGKEY");
    await waitFor(async () => !(await (await fetch(`${url}/api/state`)).json()).running);
    await hook(url, flagEvent("y", { api_key: "CLIENTKEY123" })); // shop by key
    await waitFor(() => engine.runs.length === 3);
    assert.equal(engine.runs[2].matrix.app.baseUrl, "http://shop:3000");
    await waitFor(async () => !(await (await fetch(`${url}/api/state`)).json()).running);
    await hook(url, flagEvent("z", { id: 999, name: "Unknown" })); // unattributable: last app run (shop)
    await waitFor(() => engine.runs.length === 4);
    assert.equal(engine.runs[3].matrix.app.baseUrl, "http://shop:3000");
  });
});

test("webhook registration: explains FLAGMATRIX_PUBLIC_URL when unset", async () => {
  await withStudio({ apps: [ymlApp()] }, async ({ url }) => {
    const res = await json(`${url}/api/apps/shop/webhook`, "POST", {});
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "public_url_missing");
    assert.match(body.message, /FLAGMATRIX_PUBLIC_URL .*Flagsmith can reach/);
  });
});

test("webhook registration: registers via the admin API with a generated secret that then verifies events", async () => {
  await withStudio({ apps: [ymlApp()], publicUrl: "http://flagmatrix:4000/" }, async ({ url, dataDir, engine }) => {
    await prepared(url);
    const res = await json(`${url}/api/apps/shop/webhook`, "POST", {});
    assert.equal(res.status, 200);
    assert.equal((await res.json()).url, "http://flagmatrix:4000/api/flagsmith-webhook");
    const sent = flagsmith.webhooks.at(-1);
    assert.equal(sent.url, "http://flagmatrix:4000/api/flagsmith-webhook");
    assert.equal(sent.enabled, true);
    assert.match(sent.secret, /^[0-9a-f]{48}$/);
    const stored = JSON.parse(await readFile(path.join(dataDir, "secrets.json"), "utf8"));
    assert.equal(stored.shop.secret, sent.secret);
    assert.equal((await hook(url, flagEvent("a"))).status, 401);
    assert.equal((await hook(url, flagEvent("a"), sent.secret)).status, 202);
    await waitFor(() => engine.runs.length === 1);
    assert.equal((await (await fetch(`${url}/api/apps/shop`)).json()).webhook.registered, true);
  });
});

test("webhook registration is idempotent: a second call updates Flagsmith's webhook instead of adding another", async () => {
  await withStudio({ apps: [ymlApp()], publicUrl: "http://flagmatrix:4000/" }, async ({ url, dataDir }) => {
    flagsmith.webhooks.length = 0;
    await prepared(url);
    assert.equal((await json(`${url}/api/apps/shop/webhook`, "POST", {})).status, 200);
    const first = flagsmith.webhooks.length;
    const res = await json(`${url}/api/apps/shop/webhook`, "POST", {});
    assert.equal(res.status, 200);
    assert.equal((await res.json()).updated, true);
    assert.equal(flagsmith.webhooks.length, first);
  });
});

test("webhook status reflects Flagsmith: an existing webhook counts as on and its secret is adopted when ours was lost", async () => {
  await withStudio({ apps: [ymlApp()], publicUrl: "http://flagmatrix:4000/" }, async ({ url, dataDir }) => {
    flagsmith.webhooks.length = 0;
    flagsmith.webhooks.push({ id: 77, url: "http://flagmatrix:4000/api/flagsmith-webhook", enabled: true, secret: "lostsecret" });
    await prepared(url);
    const wh = (await (await fetch(`${url}/api/apps/shop`)).json()).webhook;
    assert.equal(wh.registered, true);
    assert.equal(wh.existsInFlagsmith, true);
    const stored = JSON.parse(await readFile(path.join(dataDir, "secrets.json"), "utf8"));
    assert.equal(stored.shop.secret, "lostsecret");
  });
});

// ---- auth ------------------------------------------------------------------------------------------

test("auth: FLAGMATRIX_STUDIO_TOKEN protects the UI and API (basic or bearer); the webhook uses its HMAC instead", async () => {
  await withStudio({ apps: [ymlApp()], studioToken: "letmein" }, async ({ url }) => {
    const anon = await fetch(`${url}/api/apps`);
    assert.equal(anon.status, 401);
    assert.match(anon.headers.get("www-authenticate"), /Basic/);
    assert.equal((await fetch(`${url}/`)).status, 401);
    assert.equal((await fetch(`${url}/api/apps`, { headers: { authorization: "Bearer wrong" } })).status, 401);
    assert.equal((await fetch(`${url}/api/apps`, { headers: { authorization: "Bearer letmein" } })).status, 200);
    const basic = Buffer.from("anyone:letmein").toString("base64");
    assert.equal((await fetch(`${url}/api/apps`, { headers: { authorization: `Basic ${basic}` } })).status, 200);
    assert.equal((await fetch(`${url}/`, { headers: { authorization: `Basic ${basic}` } })).status, 200);
    assert.equal((await hook(url, flagEvent("a"))).status, 202);
    assert.equal((await fetch(`${url}/health`)).status, 200);
    // the socket needs the token too
    const denied = await new Promise((resolve) => { const ws = new WebSocket(url.replace("http", "ws") + "/ws"); ws.on("error", () => resolve("denied")); ws.on("open", () => resolve("open")); });
    assert.equal(denied, "denied");
    const allowed = await new Promise((resolve) => { const ws = new WebSocket(url.replace("http", "ws") + "/ws", { headers: { authorization: "Bearer letmein" } }); ws.on("error", () => resolve("denied")); ws.on("open", () => { ws.close(); resolve("open"); }); });
    assert.equal(allowed, "open");
  });
});

// ---- static + artifacts ----------------------------------------------------------------------------

test("static UI is served; artifacts only serve slot jpgs inside the artifacts dir", async () => {
  await withStudio({}, async ({ url, dataDir }) => {
    assert.equal((await fetch(`${url}/`)).status, 200);
    assert.equal((await fetch(`${url}/app.js`)).status, 200);
    const favicon = await fetch(`${url}/favicon.ico`);
    assert.equal(favicon.status, 200);
    assert.equal(favicon.headers.get("content-type"), "image/x-icon");
    assert.equal((await fetch(`${url}/no-such-file.js`)).status, 404);
    assert.equal((await fetch(`${url}/artifacts/r1/slot_1/1.png`)).status, 404);
    assert.equal((await fetch(`${url}/artifacts/r1/slot_1/1.jpg`)).status, 404);
    await mkdir(path.join(dataDir, "artifacts", "r1", "slot_1"), { recursive: true });
    await writeFile(path.join(dataDir, "artifacts", "r1", "slot_1", "1.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const ok = await fetch(`${url}/artifacts/r1/slot_1/1.jpg`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    assert.equal((await fetch(`${url}/artifacts/%2e%2e/slot_1/1.jpg`)).status, 404);
    assert.equal((await fetch(`${url}/artifacts/..%2f..%2fetc/slot_1/1.jpg`)).status, 404);
  });
});
