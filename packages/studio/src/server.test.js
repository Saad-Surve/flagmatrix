import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createStudio } from "./server.js";

let fake, studio, base, lastRunBody;

before(async () => {
  fake = createServer((req, res) => {
    if (req.url === "/api/run" && req.method === "POST") {
      let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { lastRunBody = JSON.parse(b); res.setHeader("content-type", "application/json"); res.end("{}"); });
      return;
    }
    res.statusCode = 404; res.end("{}");
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  studio = createStudio({ runnerUrl: `http://127.0.0.1:${fake.address().port}` });
  await new Promise((r) => studio.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${studio.address().port}`;
});
after(() => { studio.closeAllConnections?.(); studio.close(); fake.closeAllConnections?.(); fake.close(); });

const plan = async (q) => (await fetch(`${base}/api/plan?${q}`)).json();

test("auto picks pairwise for crave with fewer than 18 slots", async () => {
  const p = await plan("strategy=auto&mobile=1");
  assert.equal(p.strategy, "pairwise");
  assert.equal(p.totalCombinations, 18);
  assert.ok(p.slots.length < 18, `got ${p.slots.length}`);
  assert.ok(p.dimensions.length > 0);
});

test("exhaustive returns every combination", async () => {
  const p = await plan("strategy=exhaustive&mobile=0");
  assert.equal(p.strategy, "exhaustive");
  assert.equal(p.slots.length, 18);
});

test("mobile=0 drops extra tiles", async () => {
  const on = await plan("strategy=pairwise&mobile=1");
  const off = await plan("strategy=pairwise&mobile=0");
  assert.ok(on.slots.some((s) => s.extra));
  assert.ok(!off.slots.some((s) => s.extra));
});

test("bad strategy is rejected", async () => {
  assert.equal((await fetch(`${base}/api/plan?strategy=nope`)).status, 400);
});

test("/api/run builds the overridden matrix server-side", async () => {
  const res = await fetch(`${base}/api/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ strategy: "exhaustive", mobile: false }) });
  assert.equal(res.status, 200);
  assert.equal(lastRunBody.matrix.strategy.mode, "exhaustive");
  assert.deepEqual(lastRunBody.matrix.extraTiles, []);
});

test("artifact proxy only allows slot jpgs; static assets served", async () => {
  assert.equal((await fetch(`${base}/artifacts/r1/../../etc/passwd`)).status, 404);
  assert.equal((await fetch(`${base}/artifacts/r1/slot_1/1.png`)).status, 404);
  assert.equal((await fetch(`${base}/artifacts/r1/slot_1/1.jpg`)).status, 404); // fake runner 404
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/app.js`)).status, 200);
});

// ---- Flagsmith webhook → debounced re-run ------------------------------------------------
import { createHmac } from "node:crypto";
import { WebSocket } from "ws";

const sign = (body, secret) => createHmac("sha256", secret).update(body).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withStudio(opts, fn) {
  const runs = [];
  let release = null; // when set, /api/run blocks until release()
  const runner = createServer((req, res) => {
    if (req.url === "/api/run" && req.method === "POST") {
      let b = ""; req.on("data", (c) => (b += c));
      req.on("end", async () => {
        runs.push({ at: Date.now(), body: JSON.parse(b) });
        if (release) await new Promise((r) => { const prev = release; release = () => { prev?.(); r(); }; });
        res.setHeader("content-type", "application/json"); res.end("{}");
      });
      return;
    }
    res.statusCode = 404; res.end("{}");
  });
  await new Promise((r) => runner.listen(0, "127.0.0.1", r));
  const s = createStudio({ runnerUrl: `http://127.0.0.1:${runner.address().port}`, debounceMs: 80, ...opts });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${s.address().port}`;
  const ctl = { runs, hold: () => { release = () => {}; }, free: () => { const r = release; release = null; r?.(); } };
  try { await fn(url, ctl); } finally { ctl.free(); s.closeAllConnections?.(); s.close(); runner.closeAllConnections?.(); runner.close(); }
}
const hook = (url, payload, secret) => {
  const body = JSON.stringify(payload);
  return fetch(`${url}/api/flagsmith-webhook`, { method: "POST", headers: secret ? { "x-flagsmith-signature": sign(body, secret) } : {}, body });
};
const flagEvent = (name) => ({ event_type: "FLAG_UPDATED", data: { new_state: { feature: { name }, environment: { name: "Development" } } } });

test("webhook: bad/missing signature -> 401, good signature -> 202", async () => {
  await withStudio({ webhookSecret: "s3cret" }, async (url, ctl) => {
    assert.equal((await hook(url, flagEvent("a"))).status, 401);
    assert.equal((await hook(url, flagEvent("a"), "wrong")).status, 401);
    await sleep(200);
    assert.equal(ctl.runs.length, 0);
    assert.equal((await hook(url, flagEvent("a"), "s3cret")).status, 202);
    await sleep(300);
    assert.equal(ctl.runs.length, 1);
    const st = await (await fetch(`${url}/api/webhook-status`)).json();
    assert.equal(st.count, 1);
    assert.equal(st.lastSummary, "a changed in Development");
  });
});

test("webhook: no secret configured accepts unsigned", async () => {
  await withStudio({ webhookSecret: "" }, async (url, ctl) => {
    assert.equal((await hook(url, flagEvent("a"))).status, 202);
    await sleep(300);
    assert.equal(ctl.runs.length, 1);
  });
});

test("webhook: bursts are debounced into one run, broadcast precedes it, last /api/run settings are reused", async () => {
  await withStudio({ webhookSecret: "k", debounceMs: 800 }, async (url, ctl) => {
    await fetch(`${url}/api/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ strategy: "exhaustive", mobile: false }) });
    ctl.runs.length = 0;
    const ws = new WebSocket(url.replace("http", "ws") + "/ws");
    const messages = [];
    ws.on("message", (d) => messages.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.on("open", r));
    for (const n of ["f1", "f2", "f3"]) { await hook(url, flagEvent(n), "k"); await sleep(20); }
    await sleep(1600);
    ws.close();
    assert.equal(ctl.runs.length, 1);
    assert.equal(ctl.runs[0].body.matrix.strategy.mode, "exhaustive");
    assert.deepEqual(ctl.runs[0].body.matrix.extraTiles, []);
    const change = messages.find((m) => m.type === "flagsmith_change");
    assert.ok(change && change.at && /f1.*f3/.test(change.summary), JSON.stringify(messages));
  });
});

test("webhook: while a run is in progress changes queue exactly one pending re-run", async () => {
  await withStudio({ webhookSecret: "k" }, async (url, ctl) => {
    ctl.hold();
    await hook(url, flagEvent("a"), "k");
    await sleep(250);
    assert.equal(ctl.runs.length, 1); // first run started, blocked
    for (const n of ["b", "c", "d"]) { await hook(url, flagEvent(n), "k"); await sleep(120); }
    await sleep(150);
    assert.equal(ctl.runs.length, 1); // still only the blocked one
    assert.equal((await (await fetch(`${url}/api/webhook-status`)).json()).pendingRerun, true);
    ctl.free();
    await sleep(300);
    assert.equal(ctl.runs.length, 2); // one pending re-run, not three
    await sleep(300);
    assert.equal(ctl.runs.length, 2);
  });
});

// ---- Multi-app --------------------------------------------------------------------------------
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseApps } from "./server.js";

const examples = path.resolve(import.meta.dirname, "../../contracts/examples");
function twoApps() {
  const dir = mkdtempSync(path.join(tmpdir(), "fm-apps-"));
  writeFileSync(path.join(dir, "crave.json"), JSON.stringify({ environmentKey: "CRAVE_KEY", environmentId: 1 }));
  writeFileSync(path.join(dir, "pulse.json"), JSON.stringify({ environmentKey: "PULSE_KEY", environmentId: 2 }));
  return [
    { id: "crave", label: "Crave", matrixPath: path.join(examples, "crave.matrix.json"), baseUrl: "http://crave:3000", publicUrl: "http://localhost:3000", seedFile: path.join(dir, "crave.json") },
    { id: "pulse", label: "Pulse", matrixPath: path.join(examples, "pulse.matrix.json"), baseUrl: "http://pulse:3001", publicUrl: "http://localhost:3001", seedFile: path.join(dir, "pulse.json") },
  ];
}
const postRun = (url, body) => fetch(`${url}/api/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("parseApps accepts JSON and the simple list form, and rejects bad ids", () => {
  assert.deepEqual(parseApps('[{"id":"a","matrix":"/m.json","baseUrl":"http://a:1"}]').map((a) => [a.id, a.label, a.baseUrl]), [["a", "a", "http://a:1"]]);
  const simple = parseApps("crave|Crave|/c.json|http://crave:3000|http://localhost:3000|/seed/f.json; pulse|Pulse|/p.json");
  assert.deepEqual(simple.map((a) => [a.id, a.matrixPath, a.seedFile]), [["crave", "/c.json", "/seed/f.json"], ["pulse", "/p.json", undefined]]);
  assert.throws(() => parseApps('[{"id":"../x","matrix":"/m"}]'), /invalid app id/);
  assert.deepEqual(parseApps(""), []);
});

test("multi-app: /api/config lists apps; plan and run use the selected app's baseUrl and environment key", async () => {
  await withStudio({ apps: twoApps(), webhookSecret: "" }, async (url, ctl) => {
    const config = await (await fetch(`${url}/api/config`)).json();
    assert.deepEqual(config.apps.map((a) => a.id), ["crave", "pulse"]);
    const pulsePlan = await (await fetch(`${url}/api/plan?app=pulse`)).json();
    assert.equal(pulsePlan.app, "pulse");
    assert.match(pulsePlan.matrixName, /Pulse/i);
    assert.equal(pulsePlan.flows[0].id, "upgrade");
    assert.equal((await fetch(`${url}/api/plan?app=nope`)).status, 400);
    await postRun(url, { app: "pulse" });
    assert.equal(ctl.runs[0].body.matrix.app.baseUrl, "http://pulse:3001");
    assert.equal(ctl.runs[0].body.matrix.flagsmith.environmentKey, "PULSE_KEY");
    await fetch(`${url}/api/run?app=crave`, { method: "POST", body: "{}" });
    assert.equal(ctl.runs[1].body.matrix.app.baseUrl, "http://crave:3000");
    assert.equal(ctl.runs[1].body.matrix.flagsmith.environmentKey, "CRAVE_KEY");
  });
});

test("multi-app webhook: re-runs the app whose environment matches the payload, else the last-used app", async () => {
  await withStudio({ apps: twoApps(), webhookSecret: "" }, async (url, ctl) => {
    const event = (environment) => ({ event_type: "FLAG_UPDATED", data: { new_state: { feature: { name: "f" }, environment } } });
    await postRun(url, { app: "pulse" });
    ctl.runs.length = 0;
    await hook(url, event({ id: 1, name: "Development" })); // Crave's environment id
    await sleep(400);
    assert.equal(ctl.runs.length, 1);
    assert.equal(ctl.runs[0].body.matrix.flagsmith.environmentKey, "CRAVE_KEY");
    await hook(url, event({ id: 999, name: "Unknown" })); // unattributable: last app used in the UI (pulse)
    await sleep(400);
    assert.equal(ctl.runs.length, 2);
    assert.equal(ctl.runs[1].body.matrix.flagsmith.environmentKey, "PULSE_KEY");
    await hook(url, event({ id: 2, name: "Development" }));
    await sleep(400);
    assert.equal(ctl.runs[2].body.matrix.app.baseUrl, "http://pulse:3001");
  });
});
