import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultMatrixPath = path.resolve(here, "../..", "contracts/examples/crave.matrix.json");
const STRATEGIES = new Set(["auto", "exhaustive", "pairwise"]);
const ARTIFACT_RE = /^\/artifacts\/[^/]+\/slot_\d+\/\d+\.jpg$/;
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
};

/**
 * FLAGMATRIX_APPS: a JSON array of {id,label,matrix,baseUrl,publicUrl,seedFile}, or a simple list of
 * `id|label|matrix|baseUrl|publicUrl|seedFile` entries separated by `;` (trailing fields optional).
 * baseUrl is the app as the runner reaches it, publicUrl is the "open app" link, seedFile holds the
 * app's Flagsmith environmentKey/environmentId (written by its seeder).
 */
export function parseApps(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return [];
  let list;
  if (text.startsWith("[") || text.startsWith("{")) {
    const parsed = JSON.parse(text);
    list = Array.isArray(parsed) ? parsed : [parsed];
  } else {
    list = text.split(/[;\n]+/).map((e) => e.trim()).filter(Boolean).map((entry) => {
      const [id, label, matrix, baseUrl, publicUrl, seedFile] = entry.split("|").map((x) => x.trim());
      return { id, label, matrix, baseUrl, publicUrl, seedFile };
    });
  }
  const seen = new Set();
  return list.map((a) => {
    const id = String(a?.id ?? "").trim();
    if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error(`FLAGMATRIX_APPS: invalid app id "${id}"`);
    if (seen.has(id)) throw new Error(`FLAGMATRIX_APPS: duplicate app id "${id}"`);
    seen.add(id);
    const matrix = a.matrix ?? a.matrixPath;
    if (!matrix) throw new Error(`FLAGMATRIX_APPS: app "${id}" needs a matrix path`);
    return {
      id, label: a.label || id, matrixPath: String(matrix),
      baseUrl: a.baseUrl || undefined, publicUrl: a.publicUrl || undefined, seedFile: a.seedFile || undefined,
    };
  });
}

/** Start Studio. Options override env so tests can use random ports / fake runners. */
export function createStudio(options = {}) {
  const runnerUrl = (options.runnerUrl ?? process.env.RUNNER_URL ?? "http://localhost:4002").replace(/\/+$/, "");
  const matrixPath = options.matrixPath ?? process.env.MATRIX_PATH ?? defaultMatrixPath;
  const seedFile = options.seedFile ?? process.env.FLAGMATRIX_SEED_FILE;
  const craveUrl = process.env.CRAVE_PUBLIC_URL ?? "http://localhost:3000";
  const apps = options.apps ?? parseApps(process.env.FLAGMATRIX_APPS);
  if (!apps.length) apps.push({ id: "crave", label: "Crave", matrixPath, publicUrl: craveUrl, seedFile });
  const config = {
    craveUrl: apps[0].publicUrl ?? craveUrl,
    flagsmithUrl: process.env.FLAGSMITH_PUBLIC_URL ?? "http://localhost:8000",
    apps: apps.map((a) => ({ id: a.id, label: a.label, publicUrl: a.publicUrl ?? null })),
  };
  const getApp = (id) => {
    if (id == null || id === "") return apps[0];
    const found = apps.find((a) => a.id === id);
    if (!found) throw new HttpError(400, "unknown_app", `unknown app "${id}"; known: ${apps.map((a) => a.id).join(", ")}`);
    return found;
  };
  const readSeed = async (app) => {
    if (!app.seedFile) return {};
    try { return JSON.parse(await readFile(app.seedFile, "utf8")); } catch { return {}; }
  };

  let runnerModule;
  const generatePlan = async (matrix) => {
    runnerModule ??= await import("@flagmatrix/runner");
    return runnerModule.generatePlan(matrix);
  };
  // Load an app's matrix and point it at that app: runner-visible base URL and the app's own Flagsmith environment key.
  const loadMatrix = async (app) => {
    const matrix = JSON.parse(await readFile(app.matrixPath, "utf8"));
    return await applyApp(matrix, app);
  };
  const applyApp = async (matrix, app) => {
    const copy = structuredClone(matrix);
    if (app.baseUrl) copy.app = { ...(copy.app ?? {}), baseUrl: app.baseUrl };
    const key = (await readSeed(app)).environmentKey;
    if (key) copy.flagsmith = { ...(copy.flagsmith ?? {}), environmentKey: String(key) };
    return copy;
  };
  const withOverrides = (matrix, { strategy, mobile }) => {
    const copy = structuredClone(matrix);
    if (strategy && STRATEGIES.has(strategy) && strategy !== "auto") copy.strategy = { ...(copy.strategy ?? {}), mode: strategy };
    else if (strategy === "auto") copy.strategy = { ...(copy.strategy ?? {}), mode: "auto" };
    if (mobile === false) copy.extraTiles = [];
    return copy;
  };
  const parseOpts = (get) => {
    const strategy = get("strategy") ?? "auto";
    if (!STRATEGIES.has(strategy)) throw new HttpError(400, "bad_strategy", "strategy must be auto, exhaustive or pairwise");
    return { strategy, mobile: get("mobile") !== "0" && get("mobile") !== false && get("mobile") !== "false" };
  };

  // ---- live re-run on Flagsmith change -------------------------------------
  const debounceMs = options.debounceMs ?? Number(process.env.FLAGMATRIX_WEBHOOK_DEBOUNCE_MS ?? 3000);
  const busyRetryMs = options.busyRetryMs ?? 2000;
  // Signing secrets: the Flagsmith webhook is registered per project, so any app's seed file may hold one.
  const getSecrets = async () => {
    if (options.webhookSecret !== undefined) return options.webhookSecret ? [options.webhookSecret] : [];
    const found = [];
    for (const app of apps) { const secret = (await readSeed(app)).webhookSecret; if (secret) found.push(String(secret)); }
    return found;
  };
  /** Which app does a webhook belong to? Match the payload's environment (id / api key) to each app's seed file. */
  const appForPayload = async (payload) => {
    const d = payload?.data ?? {};
    const state = d.new_state ?? d.previous_state ?? d;
    const envs = [state?.environment, d.environment, payload?.environment].filter((e) => e && typeof e === "object");
    const ids = new Set(envs.flatMap((e) => [e.id, e.environment_id]).filter((x) => x != null).map(String));
    const keys = new Set(envs.flatMap((e) => [e.api_key, e.key, e.environment_key]).filter(Boolean).map(String));
    for (const app of apps) {
      const seed = await readSeed(app);
      if ((seed.environmentKey && keys.has(String(seed.environmentKey))) || (seed.environmentId != null && ids.has(String(seed.environmentId)))) return app;
    }
    return undefined;
  };
  const live = {
    lastOpts: { strategy: "auto", mobile: true }, // last settings used via /api/run
    lastAppId: apps[0].id, // last app run from the UI; fallback target for webhooks we cannot attribute
    targets: new Set(),    // app ids whose environments changed since the last fired run
    timer: null, busyTimer: null,
    inFlight: 0,      // runs Studio is currently proxying/starting
    pending: false,   // one re-run waiting for the current run to finish
    summaries: [],    // summaries coalesced since the last fired run
    status: { count: 0, lastReceivedAt: null, lastSummary: null, lastRunStartedAt: null, lastRunStatus: null, rerunsTriggered: 0, lastRerunApps: [] },
  };
  let wss; // assigned below
  const broadcast = (message) => {
    const text = JSON.stringify(message);
    for (const c of wss?.clients ?? []) if (c.readyState === WebSocket.OPEN) c.send(text);
  };
  const scheduleRerun = () => {
    clearTimeout(live.timer);
    live.timer = setTimeout(() => { live.timer = null; void fireRerun(); }, debounceMs);
    live.timer.unref?.();
  };
  async function fireRerun() {
    if (live.inFlight > 0) { live.pending = true; return; } // run once more when current finishes
    const summary = live.summaries.length ? [...new Set(live.summaries)].join("; ") : "Flagsmith change";
    live.summaries = [];
    const targets = [...(live.targets.size ? live.targets : [live.lastAppId])];
    live.targets = new Set();
    live.inFlight++;
    live.status.rerunsTriggered++;
    live.status.lastRunStartedAt = new Date().toISOString();
    live.status.lastRerunApps = targets;
    broadcast({ type: "flagsmith_change", at: live.status.lastRunStartedAt, summary, apps: targets });
    let busy = false;
    try {
      for (const id of targets) {
        const app = getApp(id);
        try {
          const matrix = withOverrides(await loadMatrix(app), live.lastOpts);
          const response = await fetch(`${runnerUrl}/api/run`, {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ matrix }), signal: AbortSignal.timeout(10 * 60 * 1000),
          });
          await response.arrayBuffer();
          live.status.lastRunStatus = response.status;
          if (response.status === 429) { busy = true; live.targets.add(id); } // runner busy with a run Studio didn't start
        } catch (error) {
          live.status.lastRunStatus = `error: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (busy) { // retry shortly
        live.summaries.push(summary);
        live.pending = true;
        live.busyTimer = setTimeout(() => { live.busyTimer = null; runPending(); }, busyRetryMs);
        live.busyTimer.unref?.();
      }
    } finally {
      live.inFlight--;
      if (!live.busyTimer) runPending();
    }
  }
  function runPending() {
    if (live.pending && live.inFlight === 0) { live.pending = false; void fireRerun(); }
  }
  const summarize = (payload) => {
    const d = payload?.data ?? {};
    const state = d.new_state ?? d.previous_state ?? d;
    const feature = state?.feature?.name ?? d.feature?.name ?? d.feature_name;
    const env = state?.environment?.name ?? d.environment?.name;
    const segment = state?.feature_segment?.segment_name ?? state?.feature_segment?.segment?.name;
    const what = feature ?? (payload?.event_type ? String(payload.event_type).toLowerCase().replace(/_/g, " ") : "a flag");
    const verb = payload?.event_type === "FLAG_DELETED" ? "deleted" : "changed";
    return `${what}${segment ? ` (segment override ${segment})` : ""} ${verb}${env ? ` in ${env}` : ""}`;
  };
  const verifySignature = (rawBody, signature, secret) => {
    const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(String(signature ?? ""));
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, "ok", "text/plain");
      if (req.method === "GET" && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        return send(res, 200, await readFile(path.join(here, "public", file)), type);
      }
      if (req.method === "GET" && url.pathname === "/api/config") return sendJson(res, 200, config);
      if (req.method === "GET" && url.pathname === "/api/plan") {
        const opts = parseOpts((k) => url.searchParams.get(k));
        const app = getApp(url.searchParams.get("app"));
        const matrix = await loadMatrix(app);
        const plan = await generatePlan(withOverrides(matrix, opts));
        // Label lookup for the client; extra field alongside the Plan.
        const dimensions = matrix.dimensions.map((d) => ({
          id: d.id, label: d.label ?? d.id, kind: d.kind,
          values: d.values.map((v) => ({ id: v.id, label: v.label ?? v.id })),
        }));
        const flows = (matrix.flows ?? []).map((f) => ({ id: f.id, label: f.label ?? f.id }));
        return sendJson(res, 200, { ...plan, dimensions, flows, requestedStrategy: opts.strategy, mobile: opts.mobile, app: app.id });
      }
      if (req.method === "GET" && url.pathname === "/api/state") return proxy(req, res, runnerUrl, "/api/state");
      if (req.method === "POST" && url.pathname === "/api/run") {
        // Studio builds the overridden matrix itself; client sends only {strategy, mobile, flowId?}.
        const raw = (await readBody(req)).toString("utf8");
        let body = {};
        if (raw.trim()) {
          try { body = JSON.parse(raw); } catch { throw new HttpError(400, "bad_json", "request body must be JSON"); }
        }
        const opts = parseOpts((k) => (url.searchParams.get(k) ?? body?.[k]) === undefined ? null : String(url.searchParams.get(k) ?? body[k]));
        const app = getApp(url.searchParams.get("app") ?? (typeof body?.app === "string" ? body.app : undefined));
        const matrix = body?.matrix ? await applyApp(body.matrix, app) : withOverrides(await loadMatrix(app), opts);
        const payload = { matrix, ...(typeof body?.flowId === "string" ? { flowId: body.flowId } : {}) };
        live.lastOpts = opts;
        live.lastAppId = app.id;
        live.inFlight++;
        try { return await proxy(req, res, runnerUrl, "/api/run", Buffer.from(JSON.stringify(payload))); }
        finally { live.inFlight--; runPending(); }
      }
      if (req.method === "POST" && url.pathname === "/api/flagsmith-webhook") {
        const raw = await readBody(req);
        const secrets = await getSecrets();
        if (secrets.length && !secrets.some((secret) => verifySignature(raw, req.headers["x-flagsmith-signature"], secret))) {
          return sendJson(res, 401, { error: "bad_signature", message: "X-Flagsmith-Signature did not match" });
        }
        let payload = {};
        try { payload = JSON.parse(raw.toString("utf8") || "{}"); } catch { /* non-JSON ping: still counts as a change */ }
        const summary = summarize(payload);
        const target = await appForPayload(payload);
        live.targets.add((target ?? getApp(live.lastAppId)).id);
        live.status.count++;
        live.status.lastReceivedAt = new Date().toISOString();
        live.status.lastSummary = summary;
        live.summaries.push(summary);
        scheduleRerun();
        return sendJson(res, 202, { accepted: true, debounceMs });
      }
      if (req.method === "GET" && url.pathname === "/api/webhook-status") {
        return sendJson(res, 200, {
          ...live.status, secretConfigured: (await getSecrets()).length > 0, debounceMs, lastAppId: live.lastAppId,
          running: live.inFlight > 0, pendingRerun: live.pending, debouncing: live.timer !== null, lastOpts: live.lastOpts,
        });
      }
      if (req.method === "GET" && ARTIFACT_RE.test(url.pathname)) return proxyArtifact(res, runnerUrl, url.pathname);
      return sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.code, message: error.message });
      return sendJson(res, 500, { error: "internal", message: error instanceof Error ? error.message : String(error) });
    }
  });

  // WebSocket relay: browser <-> Studio <-> runner. Each browser socket owns one upstream, reconnected on drop.
  wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/ws") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (client) => relay(client, runnerUrl));
  });
  server.on("close", () => { clearTimeout(live.timer); clearTimeout(live.busyTimer); for (const c of wss.clients) c.terminate(); });

  return server;
}

function relay(client, runnerUrl) {
  const upstreamUrl = runnerUrl.replace(/^http/, "ws") + "/ws";
  let upstream;
  let closed = false;
  let timer;
  let delay = 500;
  const connect = () => {
    if (closed) return;
    upstream = new WebSocket(upstreamUrl);
    upstream.on("open", () => { delay = 500; });
    upstream.on("message", (data, isBinary) => {
      if (client.readyState === WebSocket.OPEN) client.send(isBinary ? data : data.toString());
    });
    upstream.on("error", () => {});
    upstream.on("close", () => {
      if (closed) return;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 5000);
    });
  };
  client.on("close", () => { closed = true; clearTimeout(timer); upstream?.terminate(); });
  client.on("error", () => {});
  connect();
}

async function proxy(req, res, runnerUrl, endpoint, body) {
  try {
    const response = await fetch(`${runnerUrl}${endpoint}`, {
      method: req.method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body,
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    const content = Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
    res.end(content);
  } catch (error) {
    sendJson(res, 502, { error: "runner_unavailable", message: error instanceof Error ? error.message : String(error) });
  }
}

async function proxyArtifact(res, runnerUrl, artifactPath) {
  try {
    const response = await fetch(`${runnerUrl}${artifactPath}`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return send(res, response.status, "Screenshot unavailable", "text/plain");
    res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" });
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    send(res, 502, `Could not load screenshot: ${error instanceof Error ? error.message : String(error)}`, "text/plain");
  }
}

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 5_000_000) throw new HttpError(413, "too_large", "request body too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function send(res, status, body, contentType) {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}
function sendJson(res, status, value) { send(res, status, JSON.stringify(value), "application/json"); }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4000);
  createStudio().listen(port, "0.0.0.0", () =>
    console.log(`FlagMatrix Studio listening on ${port}; runner ${process.env.RUNNER_URL ?? "http://localhost:4002"}`));
}
