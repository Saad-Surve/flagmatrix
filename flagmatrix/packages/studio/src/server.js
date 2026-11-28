/**
 * The FlagMatrix server: Studio UI + HTTP API + live WebSocket, with the runner engine embedded.
 * See packages/studio/README.md (Endpoints) for the API. Everything that needs the runner library
 * goes through the injected `lib` (src/core.js), so tests run against fakes.
 */
import { createServer } from "node:http";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { createEngine, keyOf, loadLib } from "./core.js";
import { createStore } from "./store.js";
import { describeFailures, describeMatrix, describePlan, describeStep, flowSummary, impactText } from "./public/describe.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");
const STRATEGIES = new Set(["auto", "exhaustive", "pairwise"]);
const ARTIFACT_RE = /^\/artifacts\/([^/]+)\/(slot_\d+)\/(\d+\.jpg)$/;
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".ico": "image/x-icon",
};
const CATALOG_TTL_MS = 30_000;

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const slug = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const isHttpUrl = (value) => { try { return /^https?:$/.test(new URL(value).protocol); } catch { return false; } };
const errorText = (error) => (error instanceof Error ? error.message : String(error));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Create the server. Options (all optional, they override environment/config):
 *   config      a ResolvedConfig (runner `loadConfig()` shape); default: loaded from env + flagmatrix.yml
 *   lib         runner library bridge (see core.js)
 *   engine      a RunnerEngine-like (EventEmitter emitting "event" with RunEvents; run(matrix, {flowId, environmentKey, admin}))
 *   admin       a FlagsmithAdmin-like instance (otherwise built from config.flagsmith)
 *   history     a RunHistory-like (save/list/get)
 *   dataDir, studioToken, publicUrl, webhookSecret, debounceMs, env
 */
export function createStudio(options = {}) {
  const env = options.env ?? process.env;
  let ctxPromise;
  const getCtx = () => (ctxPromise ??= buildContext(options, env));

  // ---- single-flight run state -------------------------------------------------
  const state = { active: null }; // { appId, flowId, runId, startedAt }
  const live = {
    lastOpts: { strategy: "auto", mobile: true },
    lastAppId: null,
    targets: new Set(),
    timer: null,
    pending: false,
    summaries: [],
    status: { count: 0, lastReceivedAt: null, lastSummary: null, lastRunStartedAt: null, lastRunStatus: null, rerunsTriggered: 0, lastRerunApps: [] },
  };
  const catalogCache = new Map(); // appId -> { at, value }
  const envCache = new Map();     // appId -> { key, id }
  const failureCache = new Map(); // `${appId}/${runId}` -> plain-English failure lines
  const hookCache = new Map();    // appId -> { at, value } (what Flagsmith says about our webhook)
  let wss;
  const broadcast = (message) => {
    const text = JSON.stringify(message);
    for (const c of wss?.clients ?? []) if (c.readyState === WebSocket.OPEN) c.send(text);
  };

  // ---- apps ---------------------------------------------------------------------
  async function allApps(ctx) {
    const yml = ctx.config.apps.map((a) => ({ ...a, source: "yml", managed: true }));
    const ids = new Set(yml.map((a) => a.id));
    const stored = (await ctx.store.listApps()).filter((a) => !ids.has(a.id)).map((a) => ({
      flows: [], generate: { features: [], mobile: true }, ...a, source: "studio", managed: false,
      flagsmith: { browserApiUrl: ctx.config.flagsmith.browserApiUrl, ...(a.flagsmith ?? {}) },
    }));
    return [...yml, ...stored];
  }
  async function findApp(ctx, id) {
    const app = (await allApps(ctx)).find((a) => a.id === id);
    if (!app) throw new HttpError(404, "unknown_app", `There is no app called "${id}".`);
    return app;
  }
  const requireAdmin = (ctx) => {
    if (!ctx.admin) throw new HttpError(400, "missing_token", `Flagsmith is not connected yet. Set ${ctx.tokenHint} so FlagMatrix can read your flags, then restart it.`);
    return ctx.admin;
  };
  async function environmentOf(ctx, app) {
    const direct = app.flagsmith?.environmentKey;
    if (direct) return { key: direct, id: app.flagsmith?.environmentId };
    const cached = envCache.get(app.id);
    if (cached) return cached;
    const admin = requireAdmin(ctx);
    const ref = await admin.resolveEnvironment({ project: app.flagsmith?.project, environment: app.flagsmith?.environment }).catch((error) => {
      throw new HttpError(502, "environment_unresolved", `Could not find the Flagsmith environment for "${app.name}": ${errorText(error)}`);
    });
    const value = { key: keyOf(ref), id: ref.id };
    if (!value.key) throw new HttpError(502, "environment_unresolved", `Flagsmith did not return a client key for the environment of "${app.name}".`);
    envCache.set(app.id, value);
    return value;
  }
  /** Generate an app's versions from Flagsmith and store them (data dir). */
  async function generateFor(ctx, app, body = {}) {
    const admin = requireAdmin(ctx);
    if (typeof ctx.lib.generateMatrix !== "function") throw new HttpError(501, "unavailable", "This build of FlagMatrix cannot generate versions yet (runner library is missing generateMatrix).");
    const existing = await ctx.store.readMatrix(app.id);
    const flows = app.flows?.length ? app.flows : existing?.flows ?? [];
    if (!flows.length) throw new HttpError(400, "no_flow", "Add at least one flow (the steps a visitor takes) before generating versions.");
    const environment = await environmentOf(ctx, app);
    const result = await flagsmithCall(() => ctx.lib.generateMatrix({
      admin, environmentKey: environment.key, appUrl: app.url,
      browserApiUrl: app.flagsmith?.browserApiUrl ?? ctx.config.flagsmith.browserApiUrl,
      flows, features: body.features ?? app.generate?.features ?? [], mobile: body.mobile ?? app.generate?.mobile ?? true,
      name: app.name, sourceMatrix: existing ?? undefined,
    }));
    await ctx.store.writeMatrix(app.id, result.matrix);
    catalogCache.delete(app.id);
    return result;
  }
  /**
   * The app's matrix; when it has none yet but flagmatrix.yml / the Studio gave it flows, generate one
   * from Flagsmith on first use, so a configured app is runnable without a manual "Generate" step.
   */
  async function ensureMatrix(ctx, app) {
    const matrix = await loadMatrix(ctx, app);
    if (matrix || app.matrixPath || !app.flows?.length || !ctx.admin) return matrix;
    return (await generateFor(ctx, app)).matrix;
  }
  async function loadMatrix(ctx, app) {
    if (app.matrixPath) {
      try { return JSON.parse(await readFile(app.matrixPath, "utf8")); }
      catch (error) { throw new HttpError(500, "matrix_unreadable", `Could not read ${app.matrixPath}: ${errorText(error)}`); }
    }
    return ctx.store.readMatrix(app.id);
  }
  /** Point a stored matrix at this app: where browsers reach it, and its Flagsmith environment. */
  function materialise(ctx, matrix, app, environmentKey, { strategy, mobile } = {}) {
    const copy = structuredClone(matrix);
    copy.app = { ...(copy.app ?? {}), baseUrl: app.url };
    copy.flagsmith = {
      ...(copy.flagsmith ?? {}),
      apiUrl: app.flagsmith?.browserApiUrl ?? ctx.config.flagsmith.browserApiUrl ?? copy.flagsmith?.apiUrl,
      ...(environmentKey ? { environmentKey } : {}),
    };
    if (strategy && STRATEGIES.has(strategy)) copy.strategy = { ...(copy.strategy ?? {}), mode: strategy };
    if (mobile === false) copy.extraTiles = [];
    return copy;
  }
  async function summarise(ctx, app) {
    const [matrix, latest] = await Promise.all([
      loadMatrix(ctx, app).catch(() => null),
      ctx.history.list(app.id, 1).then((l) => l[0] ?? null).catch(() => null),
    ]);
    if (latest) latest.failureLines = await failureLines(ctx, app, latest, matrix);
    return {
      id: app.id, name: app.name, url: app.url, publicUrl: app.publicUrl ?? null,
      source: app.source, managed: app.managed, hasMatrix: Boolean(matrix),
      flagsmith: { projectName: app.flagsmith?.projectName ?? app.flagsmith?.project ?? null, environmentName: app.flagsmith?.environmentName ?? app.flagsmith?.environment ?? null },
      running: state.active?.appId === app.id,
      latestRun: latest,
    };
  }

  /** Failed versions of a run as plain sentences that say WHICH version failed (cached per run). */
  async function failureLines(ctx, app, summary, matrix) {
    if (!summary?.failingTiles?.length) return [];
    const key = `${app.id}/${summary.runId}`;
    if (failureCache.has(key)) return failureCache.get(key);
    let tiles = [];
    if (matrix) {
      const report = await ctx.history.get(app.id, summary.runId).catch(() => null);
      if (report) tiles = describePlan(report.plan, materialise(ctx, matrix, app, undefined)).tiles;
    }
    const lines = describeFailures(summary.failingTiles, tiles);
    if (tiles.length) failureCache.set(key, lines);
    return lines;
  }

  async function appDetail(ctx, app, { strategy, mobile, refresh } = {}) {
    const matrix = await ensureMatrix(ctx, app).catch(() => loadMatrix(ctx, app));
    let environment = null;
    let catalog = null;
    let catalogError = null;
    if (ctx.admin) {
      try {
        environment = await environmentOf(ctx, app);
        const hit = catalogCache.get(app.id);
        if (!refresh && hit && Date.now() - hit.at < CATALOG_TTL_MS) catalog = hit.value;
        else {
          catalog = await ctx.admin.describeEnvironment(environment.key);
          catalogCache.set(app.id, { at: Date.now(), value: catalog });
        }
      } catch (error) { catalogError = errorText(error); }
    } else catalogError = `Flagsmith is not connected. Set ${ctx.tokenHint}.`;

    let plan = null;
    let planError = null;
    if (matrix) {
      try {
        const prepared = materialise(ctx, matrix, app, environment?.key, { strategy, mobile });
        plan = describePlan(ctx.lib.generatePlan(prepared, "preview"), prepared);
      } catch (error) { planError = errorText(error); }
    }
    const flows = (matrix?.flows ?? app.flows ?? []).map((f) => ({
      id: f.id, label: f.label, description: f.description, summary: flowSummary(f), steps: f.steps.map(describeStep), raw: f,
    }));
    const secrets = await ctx.store.secrets();
    return {
      app: await summarise(ctx, app),
      settings: { flows: app.flows ?? [], generate: app.generate, integration: app.integration ?? null, browserApiUrl: app.flagsmith?.browserApiUrl ?? null },
      environment: environment ? { key: environment.key } : null,
      catalog, catalogError,
      matrix, matrixSummary: describeMatrix(matrix),
      flows, plan, planError,
      webhook: await webhookState(ctx, app, secrets, environment),
      canRun: Boolean(matrix) && !state.active,
    };
  }

  // ---- runs ---------------------------------------------------------------------
  /** Start one run. Resolves once it is accepted with { runId, done } where `done` settles with the report. */
  async function launch(ctx, app, { flowId, strategy, mobile } = {}) {
    if (state.active) {
      const who = state.active.appName ? ` for ${state.active.appName}` : "";
      throw new HttpError(409, "busy", `A run${who} is already in progress. FlagMatrix runs one at a time; try again when it finishes.`);
    }
    const run = { appId: app.id, appName: app.name, flowId: flowId ?? null, runId: null, startedAt: new Date().toISOString() };
    state.active = run; // claim the single flight before any await
    let promise;
    try {
      const stored = await ensureMatrix(ctx, app);
      if (!stored) throw new HttpError(409, "no_matrix", `"${app.name}" has no versions to test yet. Generate them from Flagsmith first.`);
      const environment = await environmentOf(ctx, app).catch((error) => { if (app.flagsmith?.environmentKey || error.code !== "missing_token") throw error; return null; });
      const matrix = materialise(ctx, stored, app, environment?.key, { strategy, mobile });
      const flow = flowId ?? matrix.flows?.[0]?.id;
      if (!matrix.flows?.some((f) => f.id === flow)) throw new HttpError(400, "unknown_flow", `This app has no flow called "${flowId}".`);
      run.flowId = flow;
      run.matrix = matrix;
      live.lastAppId = app.id;
      try {
        promise = ctx.engine.run(matrix, { flowId: flow, environmentKey: environment?.key, admin: ctx.adminConfig ?? undefined });
      } catch (error) {
        throw new HttpError(400, "invalid_matrix", `This app's versions can't be run: ${errorText(error)}`);
      }
    } catch (error) { state.active = null; throw error; }
    for (let i = 0; i < 20 && !run.runId; i++) await sleep(25); // run_queued normally arrives synchronously
    const done = Promise.resolve(promise).then(async (report) => {
      try { await ctx.history.save(app.id, report); } catch (error) { console.error(`flagmatrix: could not save run history: ${errorText(error)}`); }
      // A finished run should be available in history as soon as the UI hears about it.
      broadcast({ type: "run_finished", appId: app.id, runId: report.runId, report });
      return report;
    }).catch((error) => {
      broadcast({ type: "run_failed", appId: app.id, runId: run.runId, message: errorText(error) });
      throw error;
    }).finally(() => { state.active = null; runPending(); });
    done.catch(() => {}); // callers that do not await still must not crash the process
    return { runId: run.runId, done };
  }

  // ---- Flagsmith webhook -> debounced re-run -------------------------------------
  const debounceMs = options.debounceMs ?? Number(env.FLAGMATRIX_WEBHOOK_DEBOUNCE_MS ?? 3000);
  const scheduleRerun = () => {
    clearTimeout(live.timer);
    live.timer = setTimeout(() => { live.timer = null; void fireRerun(); }, debounceMs);
    live.timer.unref?.();
  };
  function runPending() {
    if (live.pending && !state.active && !live.timer) { live.pending = false; void fireRerun(); }
  }
  async function fireRerun() {
    if (state.active) { live.pending = true; return; }
    const summary = live.summaries.length ? [...new Set(live.summaries)].join("; ") : "Flagsmith change";
    live.summaries = [];
    const targets = [...live.targets];
    live.targets = new Set();
    if (!targets.length) return;
    live.status.rerunsTriggered++;
    live.status.lastRunStartedAt = new Date().toISOString();
    live.status.lastRerunApps = targets;
    broadcast({ type: "flagsmith_change", at: live.status.lastRunStartedAt, summary, apps: targets });
    const ctx = await getCtx();
    const remaining = [];
    for (let i = 0; i < targets.length; i++) {
      try {
        const app = await findApp(ctx, targets[i]);
        const { done } = await launch(ctx, app, live.lastOpts);
        await done;
        live.status.lastRunStatus = "finished";
      } catch (error) {
        if (error instanceof HttpError && error.code === "busy") { remaining.push(...targets.slice(i)); live.summaries.push(summary); break; }
        live.status.lastRunStatus = `error: ${errorText(error)}`;
      }
    }
    if (remaining.length) { for (const t of remaining) live.targets.add(t); live.pending = true; }
  }
  const summarize = (payload) => {
    const d = payload?.data ?? {};
    const st = d.new_state ?? d.previous_state ?? d;
    const feature = st?.feature?.name ?? d.feature?.name ?? d.feature_name;
    const envName = st?.environment?.name ?? d.environment?.name;
    const segment = st?.feature_segment?.segment_name ?? st?.feature_segment?.segment?.name;
    const what = feature ?? (payload?.event_type ? String(payload.event_type).toLowerCase().replace(/_/g, " ") : "a flag");
    const verb = payload?.event_type === "FLAG_DELETED" ? "deleted" : "changed";
    return `${what}${segment ? ` (segment override ${segment})` : ""} ${verb}${envName ? ` in ${envName}` : ""}`;
  };
  /** Which app does this webhook belong to? Match the payload's environment id / api key. */
  async function appForPayload(ctx, payload) {
    const d = payload?.data ?? {};
    const st = d.new_state ?? d.previous_state ?? d;
    const envs = [st?.environment, d.environment, payload?.environment].filter((e) => e && typeof e === "object");
    const ids = new Set(envs.flatMap((e) => [e.id, e.environment_id]).filter((x) => x != null).map(String));
    const keys = new Set(envs.flatMap((e) => [e.api_key, e.key, e.environment_key]).filter(Boolean).map(String));
    for (const app of await allApps(ctx)) {
      const f = app.flagsmith ?? {};
      if ((f.environmentKey && keys.has(String(f.environmentKey))) || (f.environmentId != null && ids.has(String(f.environmentId)))) return app;
    }
    for (const app of await allApps(ctx)) { // yml apps that name their environment: resolve it (cached)
      if (app.flagsmith?.environmentKey || !ctx.admin) continue;
      const resolved = await environmentOf(ctx, app).catch(() => null);
      if (resolved && (keys.has(String(resolved.key)) || (resolved.id != null && ids.has(String(resolved.id))))) return app;
    }
    return undefined;
  }
  const verifySignature = (rawBody, signature, secret) => {
    const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(String(signature ?? ""));
    return a.length === b.length && timingSafeEqual(a, b);
  };
  async function webhookSecrets(ctx) {
    if (options.webhookSecret !== undefined) return options.webhookSecret ? [options.webhookSecret] : [];
    return Object.values(await ctx.store.secrets()).map((s) => s?.secret).filter(Boolean);
  }

  // ---- webhook registration in Flagsmith -------------------------------------------
  const HOOK_TTL_MS = 30_000;
  const sameUrl = (a, b) => String(a ?? "").replace(/\/+$/, "") === String(b ?? "").replace(/\/+$/, "");
  const hooksEndpoint = (ctx, environmentKey) => `${ctx.adminConfig.apiUrl.replace(/\/+$/, "")}/environments/${encodeURIComponent(environmentKey)}/webhooks/`;
  async function webhookCall(ctx, method, endpoint, body) {
    const init = { method, headers: { "content-type": "application/json", accept: "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000) };
    try {
      return ctx.lib.adminFetch
        ? await ctx.lib.adminFetch(ctx.adminConfig, endpoint, init)
        : await fetch(endpoint, { ...init, headers: { ...init.headers, authorization: `Token ${ctx.adminConfig.token}` } });
    } catch (error) {
      throw new HttpError(502, "flagsmith_unreachable", `Could not reach Flagsmith at ${ctx.adminConfig.apiUrl}: ${errorText(error)}`);
    }
  }
  /** The environment's webhooks as Flagsmith has them ({ id, url, enabled, secret? }). */
  async function listWebhooks(ctx, environmentKey) {
    const res = await webhookCall(ctx, "GET", hooksEndpoint(ctx, environmentKey));
    if (!res.ok) throw new HttpError(502, "webhook_failed", `Flagsmith would not list this environment's webhooks (HTTP ${res.status}).`);
    const data = await res.json().catch(() => []);
    return Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : [];
  }
  /**
   * What is true about this app's live re-run: asks Flagsmith (cached) whether our webhook exists and is on,
   * and adopts its secret when this FlagMatrix has lost its own (so signed events keep verifying).
   */
  async function webhookState(ctx, app, secrets, environment) {
    const url = ctx.publicUrl ? `${ctx.publicUrl}/api/flagsmith-webhook` : null;
    const local = secrets[app.id];
    const base = { publicUrlConfigured: Boolean(ctx.publicUrl), url, registered: Boolean(local?.registeredAt), checked: false };
    if (!url || !ctx.admin || !ctx.adminConfig || !environment) return base;
    const hit = hookCache.get(app.id);
    if (hit && Date.now() - hit.at < HOOK_TTL_MS) return { ...base, ...hit.value };
    let value;
    try {
      const remote = (await listWebhooks(ctx, environment.key)).find((w) => sameUrl(w.url, url));
      if (remote?.enabled && !local?.secret && remote.secret) {
        await ctx.store.updateSecrets((s) => { s[app.id] = { secret: remote.secret, url, registeredAt: new Date().toISOString() }; });
      }
      const haveSecret = Boolean(local?.secret || remote?.secret);
      value = { registered: Boolean(remote?.enabled) && haveSecret, existsInFlagsmith: Boolean(remote), checked: true };
    } catch { return base; } // Flagsmith unreachable: fall back to what we remember, and do not cache
    hookCache.set(app.id, { at: Date.now(), value });
    return { ...base, ...value };
  }
  // ---- routes -------------------------------------------------------------------
  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`), handler });
  const ok = (body, status = 200) => ({ status, body });

  route("GET", "/health", async () => {
    const ctx = await getCtx();
    return ok({ ok: true, shim: await shimStatus(ctx) });
  });

  route("GET", "/api/setup", async () => {
    const ctx = await getCtx();
    const apps = await allApps(ctx);
    return ok({
      flagsmith: await flagsmithStatus(ctx),
      shim: await shimStatus(ctx),
      publicUrlConfigured: Boolean(ctx.publicUrl),
      authRequired: Boolean(ctx.studioToken),
      configPath: ctx.config.configPath ?? null,
      apps: await Promise.all(apps.map((a) => summarise(ctx, a))),
    });
  });

  route("GET", "/api/flagsmith/projects", async () => {
    const admin = requireAdmin(await getCtx());
    return ok({ projects: await flagsmithCall(() => admin.listProjects()) });
  });
  route("GET", "/api/flagsmith/projects/:id/environments", async ({ params }) => {
    const admin = requireAdmin(await getCtx());
    const id = Number(params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "bad_project", "Project ids are numbers.");
    return ok({ environments: await flagsmithCall(() => admin.listEnvironments(id)) });
  });

  route("GET", "/api/apps", async () => {
    const ctx = await getCtx();
    return ok({ apps: await Promise.all((await allApps(ctx)).map((a) => summarise(ctx, a))) });
  });

  route("POST", "/api/apps", async ({ body }) => {
    const ctx = await getCtx();
    const name = String(body.name ?? "").trim();
    if (!name) throw new HttpError(400, "bad_app", "Give the app a name.");
    if (!isHttpUrl(body.url)) throw new HttpError(400, "bad_app", `The app URL must start with http:// or https:// (got "${body.url ?? ""}").`);
    if (body.publicUrl && !isHttpUrl(body.publicUrl)) throw new HttpError(400, "bad_app", "The public URL must start with http:// or https://.");
    const f = body.flagsmith ?? {};
    if (!f.environmentKey) throw new HttpError(400, "bad_app", "Pick the Flagsmith project and environment this app uses.");
    const id = String(body.id ?? slug(name));
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new HttpError(400, "bad_app", "The app id can only use lowercase letters, digits, - and _.");
    const flows = body.flows ? parseFlows(ctx, body.flows) : [];
    const record = {
      id, name, url: body.url.replace(/\/+$/, ""), ...(body.publicUrl ? { publicUrl: body.publicUrl } : {}),
      integration: body.integration === "server" ? "server" : "browser",
      flagsmith: pick(f, ["projectId", "projectName", "environmentId", "environmentName", "environmentKey", "browserApiUrl"]),
      generate: { features: [], mobile: true, ...(body.generate ?? {}) },
      flows, createdAt: new Date().toISOString(),
    };
    await ctx.store.updateApps(async (apps) => {
      if ((await allApps(ctx)).some((a) => a.id === id)) throw new HttpError(409, "app_exists", `An app with the id "${id}" already exists.`);
      return [...apps, record];
    });
    return ok(await appDetail(ctx, await findApp(ctx, id)), 201);
  });

  route("PUT", "/api/apps/:id", async ({ params, body }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    requireEditable(app);
    const patch = {};
    if (body.name !== undefined) patch.name = String(body.name).trim() || app.name;
    if (body.url !== undefined) { if (!isHttpUrl(body.url)) throw new HttpError(400, "bad_app", "The app URL must start with http:// or https://."); patch.url = body.url.replace(/\/+$/, ""); }
    if (body.publicUrl !== undefined) patch.publicUrl = body.publicUrl || undefined;
    if (body.integration !== undefined) patch.integration = body.integration === "server" ? "server" : "browser";
    if (body.generate !== undefined) patch.generate = { ...app.generate, ...body.generate };
    if (body.flagsmith !== undefined) patch.flagsmith = { ...app.flagsmith, ...pick(body.flagsmith, ["projectId", "projectName", "environmentId", "environmentName", "environmentKey", "browserApiUrl"]) };
    if (body.flows !== undefined) patch.flows = parseFlows(ctx, body.flows);
    await ctx.store.updateApps((apps) => apps.map((a) => (a.id === app.id ? { ...a, ...patch } : a)));
    envCache.delete(app.id); catalogCache.delete(app.id);
    if (patch.flows) { // keep the saved matrix's flows in step with what the person edited
      const matrix = await ctx.store.readMatrix(app.id);
      if (matrix) await ctx.store.writeMatrix(app.id, { ...matrix, flows: patch.flows });
    }
    return ok(await appDetail(ctx, await findApp(ctx, app.id)));
  });

  route("DELETE", "/api/apps/:id", async ({ params }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    requireEditable(app);
    await ctx.store.updateApps((apps) => apps.filter((a) => a.id !== app.id));
    await ctx.store.updateSecrets((s) => { delete s[app.id]; });
    envCache.delete(app.id); catalogCache.delete(app.id);
    return ok({ deleted: app.id });
  });

  route("GET", "/api/apps/:id", async ({ params, query }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    const strategy = query.get("strategy") ?? undefined;
    if (strategy && !STRATEGIES.has(strategy)) throw new HttpError(400, "bad_strategy", "Coverage must be auto, exhaustive or pairwise.");
    return ok(await appDetail(ctx, app, { strategy, mobile: query.get("mobile") === "0" ? false : undefined, refresh: query.get("refresh") === "1" }));
  });

  route("POST", "/api/apps/:id/matrix/generate", async ({ params, body }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    if (app.matrixPath) throw new HttpError(409, "read_only", `"${app.name}" uses a matrix file from flagmatrix.yml (${app.matrixPath}). Edit that file instead.`);
    const result = await generateFor(ctx, app, body);
    return ok({ ...(await appDetail(ctx, app)), warnings: result.warnings ?? [], notes: result.notes ?? [] });
  });

  route("PUT", "/api/apps/:id/matrix", async ({ params, body }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    if (app.matrixPath) throw new HttpError(409, "read_only", `"${app.name}" uses a matrix file from flagmatrix.yml. Edit that file instead.`);
    let matrix;
    try { matrix = ctx.lib.parseMatrix(body.matrix ?? body); }
    catch (error) { throw new HttpError(400, "invalid_matrix", `That matrix is not valid: ${errorText(error)}`); }
    await ctx.store.writeMatrix(app.id, matrix);
    return ok(await appDetail(ctx, app));
  });

  route("POST", "/api/apps/:id/runs", async ({ params, body }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    const opts = runOptions(body);
    const { runId } = await launch(ctx, app, opts);
    live.lastOpts = { strategy: opts.strategy ?? "auto", mobile: opts.mobile !== false };
    return ok({ runId, appId: app.id }, 202);
  });

  route("GET", "/api/apps/:id/runs", async ({ params }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    const runs = await ctx.history.list(app.id, 50);
    const matrix = await loadMatrix(ctx, app).catch(() => null);
    for (const run of runs) run.failureLines = await failureLines(ctx, app, run, matrix);
    return ok({ runs });
  });
  route("GET", "/api/apps/:id/runs/:runId", async ({ params }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    const report = await ctx.history.get(app.id, params.runId);
    if (!report) throw new HttpError(404, "unknown_run", "That run is not in the history.");
    const stored = await loadMatrix(ctx, app).catch(() => null);
    const tiles = stored ? describePlan(report.plan, materialise(ctx, stored, app, undefined)).tiles : report.plan.slots.map((s) => ({ slotId: s.id, label: s.label, sentence: s.label, who: s.label, what: "", flags: [], viewport: "", mobile: Boolean(s.viewport?.isMobile), baseline: s.baseline, extra: s.extra }));
    const personas = new Map((stored ? describeMatrix(stored).personas : []).map((p) => [p.label, p.description]));
    const impacts = (report.experimentImpacts ?? []).map((i) => ({ ...i, text: impactText(i, personas) }));
    return ok({ report, tiles, impacts });
  });

  route("POST", "/api/run", async ({ body, query }) => {
    const ctx = await getCtx();
    const appId = query.get("app") ?? body.app;
    if (!appId) throw new HttpError(400, "bad_run", 'Say which app to run: { "app": "<id>" }.');
    const app = await findApp(ctx, String(appId));
    const opts = runOptions(body);
    // CI waits its turn: a live re-run (e.g. a Flagsmith webhook fired while CI was seeding) is not a reason to fail.
    const waitMs = Number(env.FLAGMATRIX_RUN_WAIT_MS ?? 15 * 60_000);
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        const { done } = await launch(ctx, app, opts);
        return ok({ report: await done });
      } catch (error) {
        if (!(error instanceof HttpError && error.code === "busy") || Date.now() >= deadline) throw error;
        await sleep(500);
      }
    }
  });

  route("GET", "/api/state", async () => {
    const ctx = await getCtx();
    return ok({ running: Boolean(state.active), active: state.active ? { appId: state.active.appId, runId: state.active.runId, flowId: state.active.flowId, startedAt: state.active.startedAt } : null, engine: ctx.engine.state?.() ?? null });
  });

  route("POST", "/api/flagsmith-webhook", async ({ raw, req }) => {
    const ctx = await getCtx();
    const secrets = await webhookSecrets(ctx);
    if (secrets.length && !secrets.some((s) => verifySignature(raw, req.headers["x-flagsmith-signature"], s))) {
      throw new HttpError(401, "bad_signature", "X-Flagsmith-Signature did not match any registered webhook secret.");
    }
    let payload = {};
    try { payload = JSON.parse(raw.toString("utf8") || "{}"); } catch { /* a non-JSON ping still counts as a change */ }
    const summary = summarize(payload);
    const target = await appForPayload(ctx, payload);
    const fallback = live.lastAppId ?? (await allApps(ctx))[0]?.id;
    if (!target && !fallback) return ok({ accepted: false, reason: "no apps configured" }, 202);
    live.targets.add((target ?? { id: fallback }).id);
    live.status.count++;
    live.status.lastReceivedAt = new Date().toISOString();
    live.status.lastSummary = summary;
    live.summaries.push(summary);
    catalogCache.clear();
    scheduleRerun();
    return ok({ accepted: true, debounceMs }, 202);
  });

  route("GET", "/api/webhook-status", async () => {
    const ctx = await getCtx();
    return ok({
      ...live.status, secretConfigured: (await webhookSecrets(ctx)).length > 0, debounceMs, lastAppId: live.lastAppId,
      running: Boolean(state.active), pendingRerun: live.pending, debouncing: live.timer !== null, lastOpts: live.lastOpts,
    });
  });

  route("POST", "/api/apps/:id/webhook", async ({ params }) => {
    const ctx = await getCtx();
    const app = await findApp(ctx, params.id);
    if (!ctx.publicUrl) {
      throw new HttpError(400, "public_url_missing", "To re-run automatically when a flag changes, set FLAGMATRIX_PUBLIC_URL to the address Flagsmith can reach this FlagMatrix at (for example http://flagmatrix:4000), then restart.");
    }
    requireAdmin(ctx);
    const environment = await environmentOf(ctx, app);
    const url = `${ctx.publicUrl}/api/flagsmith-webhook`;
    const secrets = await ctx.store.secrets();
    const secret = secrets[app.id]?.secret ?? randomBytes(24).toString("hex");
    // Idempotent: update our webhook if Flagsmith already has one for this address, otherwise create it.
    const existing = (await listWebhooks(ctx, environment.key)).find((w) => sameUrl(w.url, url));
    const result = existing
      ? await webhookCall(ctx, "PUT", `${hooksEndpoint(ctx, environment.key)}${existing.id}/`, { url, enabled: true, secret })
      : await webhookCall(ctx, "POST", hooksEndpoint(ctx, environment.key), { url, enabled: true, secret });
    if (!result.ok) throw new HttpError(502, "webhook_failed", `Flagsmith refused to register the webhook (HTTP ${result.status}). Check that the admin token can edit this environment.`);
    await ctx.store.updateSecrets((s) => { s[app.id] = { secret, url, registeredAt: new Date().toISOString() }; });
    hookCache.delete(app.id);
    return ok({ registered: true, url, updated: Boolean(existing) });
  });

  // ---- request pipeline -----------------------------------------------------------
  async function shimStatus(ctx) {
    try {
      const res = await (options.fetch ?? fetch)(`${ctx.config.shimUrl.replace(/\/+$/, "")}/__flagmatrix/health`, { signal: AbortSignal.timeout(1500) });
      return { url: ctx.config.shimUrl, ok: res.ok };
    } catch { return { url: ctx.config.shimUrl, ok: false }; }
  }
  async function flagsmithStatus(ctx) {
    const apiUrl = ctx.adminConfig?.apiUrl ?? ctx.config.flagsmith.adminApiUrl ?? ctx.config.flagsmith.apiUrl;
    if (!ctx.admin) {
      return { apiUrl, tokenConfigured: false, status: "missing_token", message: `FlagMatrix needs a Flagsmith admin token to read your flags. Set ${ctx.tokenHint}, then restart.`, tokenHint: ctx.tokenHint };
    }
    const result = await ctx.admin.check();
    if (result.ok) return { apiUrl, tokenConfigured: true, status: "ok", message: `Connected to Flagsmith at ${apiUrl}.`, organisations: (result.organisations ?? []).map((o) => o.name) };
    const message = result.reason === "unreachable" ? `Can't reach Flagsmith at ${apiUrl}. Check that it is running and that the address is right.`
      : result.reason === "unauthorized" ? "Flagsmith rejected the admin token. Check that it is a current token for this Flagsmith." : result.message;
    return { apiUrl, tokenConfigured: true, status: result.reason, message, detail: result.message };
  }
  async function flagsmithCall(fn) {
    try { return await fn(); }
    catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "flagsmith_error", `Flagsmith said: ${errorText(error)}`);
    }
  }

  const authorised = (req, token) => {
    if (!token) return true;
    const header = String(req.headers.authorization ?? "");
    let given = "";
    if (/^bearer /i.test(header)) given = header.slice(7).trim();
    else if (/^basic /i.test(header)) {
      const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
      given = decoded.slice(decoded.indexOf(":") + 1);
    }
    const a = Buffer.from(given), b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const server = createServer(async (req, res) => {
    try {
      const ctx = await getCtx();
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const exempt = url.pathname === "/api/flagsmith-webhook" || url.pathname === "/health";
      if (!exempt && !authorised(req, ctx.studioToken)) {
        res.setHeader("www-authenticate", 'Basic realm="FlagMatrix", charset="UTF-8"');
        return sendJson(res, 401, { error: "unauthorized", message: "This FlagMatrix needs its access token. Use any user name and the token as the password, or send Authorization: Bearer <token>." });
      }
      if (req.method === "GET" && url.pathname.startsWith("/artifacts/")) return serveArtifact(ctx, res, url.pathname);
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        let raw = Buffer.alloc(0);
        let body = {};
        if (req.method === "POST" || req.method === "PUT") {
          raw = await readBody(req);
          if (raw.length && url.pathname !== "/api/flagsmith-webhook") {
            try { body = JSON.parse(raw.toString("utf8")); } catch { throw new HttpError(400, "bad_json", "The request body must be JSON."); }
            if (!body || typeof body !== "object" || Array.isArray(body)) body = { matrix: body };
          }
        }
        const out = await r.handler({ req, raw, body, query: url.searchParams, params: m.groups ?? {} });
        return sendJson(res, out.status, out.body);
      }
      if (req.method === "GET" && !url.pathname.startsWith("/api/")) return serveStatic(res, url.pathname);
      return sendJson(res, 404, { error: "not_found", message: "Nothing here." });
    } catch (error) {
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.code, message: error.message });
      return sendJson(res, 500, { error: "internal", message: errorText(error) });
    }
  });

  wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", async (req, socket, head) => {
    try {
      const ctx = await getCtx();
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname !== "/ws") return socket.destroy();
      if (!authorised(req, ctx.studioToken)) { socket.write("HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"FlagMatrix\"\r\n\r\n"); return socket.destroy(); }
      wss.handleUpgrade(req, socket, head, (client) => {
        client.on("error", () => {});
        client.send(JSON.stringify({ type: "hello", active: state.active ? { appId: state.active.appId, runId: state.active.runId, flowId: state.active.flowId, startedAt: state.active.startedAt } : null }));
      });
    } catch { socket.destroy(); }
  });
  server.on("close", () => { clearTimeout(live.timer); for (const c of wss.clients) c.terminate(); });

  // Wire engine events to the socket as soon as the engine exists.
  getCtx().then((ctx) => {
    ctx.engine.on?.("event", (event) => {
      if (event.type === "run_finished") return; // broadcast after saving the report
      if (state.active && !state.active.runId && event.type === "run_queued") state.active.runId = event.runId;
      const extra = event.type === "run_started" && state.active?.matrix ? { tiles: describePlan(event.plan, state.active.matrix).tiles } : {};
      broadcast({ ...event, ...extra, appId: state.active?.appId });
    });
  }).catch(() => {});

  server.studio = { getCtx, state };
  return server;
}

// ---- helpers -----------------------------------------------------------------------
function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj?.[k] !== undefined && obj[k] !== null && obj[k] !== "") out[k] = obj[k];
  return out;
}
function requireEditable(app) {
  if (app.managed) throw new HttpError(409, "read_only", `"${app.name}" is managed in flagmatrix.yml, so it can't be changed here. Edit the file and restart.`);
}
function parseFlows(ctx, flows) {
  try { return ctx.lib.parseFlows(flows); }
  catch (error) { throw new HttpError(400, "invalid_flow", `That flow is not valid: ${errorText(error)}`); }
}
function runOptions(body) {
  const strategy = body.strategy ?? undefined;
  if (strategy !== undefined && !STRATEGIES.has(strategy)) throw new HttpError(400, "bad_strategy", "Coverage must be auto, exhaustive or pairwise.");
  return { flowId: typeof body.flowId === "string" ? body.flowId : undefined, strategy, mobile: body.mobile === false || body.mobile === "false" || body.mobile === "0" ? false : undefined };
}

async function buildContext(options, env) {
  const lib = options.lib ?? (await loadLib());
  let config = options.config;
  if (!config) {
    try { config = await lib.loadConfig({ env }); }
    catch (error) { throw error; }
  }
  config = {
    ...config,
    flagsmith: { apiUrl: "http://localhost:8000/api/v1", browserApiUrl: "http://localhost:8000/api/v1", ...config.flagsmith },
    apps: config.apps ?? [], runner: config.runner ?? {}, studio: config.studio ?? {},
    shimUrl: config.shimUrl ?? env.FLAGMATRIX_SHIM_URL ?? "http://localhost:4001",
  };
  const dataDir = path.resolve(options.dataDir ?? config.dataDir ?? env.FLAGMATRIX_DATA_DIR ?? ".flagmatrix");
  const adminApiUrl = config.flagsmith.adminApiUrl ?? config.flagsmith.apiUrl;
  const token = config.flagsmith.adminToken;
  const adminConfig = token ? { apiUrl: adminApiUrl, token } : null;
  const admin = options.admin ?? (adminConfig && lib.FlagsmithAdmin ? new lib.FlagsmithAdmin(adminConfig) : null);
  const engine = options.engine ?? createEngine(lib, config, path.join(dataDir, "artifacts"));
  const history = options.history ?? new lib.RunHistory(path.join(dataDir, "runs"));
  return {
    lib, config, dataDir, admin, adminConfig, engine, history,
    store: createStore(dataDir),
    artifactsDir: options.artifactsDir ?? path.join(dataDir, "artifacts"),
    studioToken: options.studioToken ?? config.studio.token ?? env.FLAGMATRIX_STUDIO_TOKEN ?? undefined,
    publicUrl: (options.publicUrl ?? config.studio.publicUrl ?? env.FLAGMATRIX_PUBLIC_URL ?? "").replace(/\/+$/, "") || null,
    tokenHint: "FLAGSMITH_ADMIN_TOKEN (or FLAGSMITH_ADMIN_TOKEN_FILE)",
  };
}

async function serveStatic(res, pathname) {
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = path.resolve(publicDir, rel);
  const type = MIME[path.extname(file)];
  if (!file.startsWith(publicDir + path.sep) || !type) return sendJson(res, 404, { error: "not_found", message: "Nothing here." });
  try {
    return send(res, 200, await readFile(file), type, "no-cache");
  } catch {
    // Single-page app: unknown paths without an extension fall back to the shell.
    if (!path.extname(pathname)) return send(res, 200, await readFile(path.join(publicDir, "index.html")), MIME[".html"], "no-cache");
    return sendJson(res, 404, { error: "not_found", message: "Nothing here." });
  }
}

async function serveArtifact(ctx, res, pathname) {
  const m = ARTIFACT_RE.exec(pathname);
  if (!m) return sendJson(res, 404, { error: "not_found", message: "Screenshot not found." });
  const runId = decodeURIComponent(m[1]);
  if (/[\\/]|\.\./.test(runId)) return sendJson(res, 404, { error: "not_found", message: "Screenshot not found." });
  const root = path.resolve(ctx.artifactsDir);
  const file = path.resolve(root, runId, m[2], m[3]);
  if (!file.startsWith(root + path.sep)) return sendJson(res, 404, { error: "not_found", message: "Screenshot not found." });
  try {
    await stat(file);
    return send(res, 200, await readFile(file), "image/jpeg", "public, max-age=3600");
  } catch { return sendJson(res, 404, { error: "not_found", message: "Screenshot not found." }); }
}

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 5_000_000) throw new HttpError(413, "too_large", "That request is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function send(res, status, body, contentType, cache = "no-store") {
  res.writeHead(status, { "content-type": contentType, "cache-control": cache, "x-content-type-options": "nosniff" });
  res.end(body);
}
function sendJson(res, status, value) { send(res, status, JSON.stringify(value), "application/json"); }

/** Entry point: load config (reporting every problem at once), then listen. */
export async function main(env = process.env) {
  const lib = await loadLib();
  let config;
  try { config = await lib.loadConfig({ env }); }
  catch (error) {
    if (error instanceof lib.ConfigError) { console.error(`FlagMatrix cannot start:\n${error.message}`); process.exit(2); }
    throw error;
  }
  const server = createStudio({ lib, config, env });
  const port = config.studio?.port ?? 4000;
  server.listen(port, "0.0.0.0", () => {
    console.log(`FlagMatrix listening on http://localhost:${port}`);
    if (!config.flagsmith.adminToken) console.log("No Flagsmith admin token yet: open the page for setup steps.");
  });
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
