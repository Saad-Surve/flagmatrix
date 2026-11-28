/**
 * Fakes shared by the tests and the dev fixture server: a fake Flagsmith admin API (node:http),
 * a fake runner engine that emits RunEvents, an in-memory run history and a local planner.
 * Nothing here is used in production.
 */
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

// ---------------------------------------------------------------- sample world: a generic shop

export function sampleCatalog(key = "CLIENTKEY123") {
  return {
    environment: { id: 7, name: "Development", apiKey: key, projectId: 10, projectName: "Acme Shop" },
    features: [
      {
        id: 1, name: "checkout_flow", description: "Which checkout a customer sees.", type: "MULTIVARIATE", enabled: true, value: "classic",
        variants: [{ value: "classic", weight: 40 }, { value: "express_sheet", weight: 40 }, { value: "split_pay", weight: 20 }],
        overrides: [{ segmentId: 2, segmentName: "VIP beta", priority: 0, enabled: true, value: "express_sheet" }],
      },
      {
        id: 2, name: "delivery_eta_mode", description: "How the delivery estimate is shown (remote config).", type: "STANDARD", enabled: true,
        value: '{"mode":"standard"}', variants: [], overrides: [],
      },
      { id: 3, name: "loyalty_upsell_bar", description: "Banner that offers loyalty points at checkout.", type: "STANDARD", enabled: true, value: null, variants: [], overrides: [
        { segmentId: 1, segmentName: "Free metro users", priority: 1, enabled: true, value: null },
      ] },
    ],
    segments: [
      { id: 2, name: "VIP beta", rules: [], plainEnglish: "beta opt in is true", priorityByFeature: { checkout_flow: 0 } },
      { id: 1, name: "Free metro users", rules: [], plainEnglish: "plan is free and city tier is metro", priorityByFeature: { loyalty_upsell_bar: 1 } },
      { id: 3, name: "Pro members", rules: [], plainEnglish: "plan is pro", priorityByFeature: {} },
    ],
    experiments: [{
      id: 3, name: "Checkout flow A/B/C", feature: "checkout_flow", status: "running",
      variants: [
        { value: "classic", label: "Classic", weight: 40 },
        { value: "express_sheet", label: "Express sheet", weight: 40 },
        { value: "split_pay", label: "Split pay", weight: 20 },
      ],
      metrics: ["order_placed"],
    }],
    warnings: [],
  };
}

export function sampleFlow() {
  const t = (testId) => ({ testId });
  return {
    id: "checkout", label: "Checkout", description: "A customer orders one item.",
    steps: [
      { action: "goto", path: "/" },
      { action: "click", target: t("add-to-cart-0"), label: "Add to cart" },
      { action: "click", target: t("open-checkout"), label: "Checkout" },
      { action: "click", target: t("place-order"), label: "Place order" },
      { action: "expectVisible", target: t("order-confirmed"), label: "Order confirmed" },
    ],
  };
}

const VIEW_DESKTOP = { id: "desktop", label: "Desktop", width: 1280, height: 800, isMobile: false };
const VIEW_MOBILE = { id: "mobile", label: "Mobile", width: 390, height: 844, isMobile: true };

export function sampleMatrix({ appUrl = "http://shop:3000", key = "CLIENTKEY123", flows = [sampleFlow()] } = {}) {
  return {
    version: 1, name: "Acme Shop",
    app: { baseUrl: appUrl },
    flagsmith: { apiUrl: "http://localhost:8000/api/v1", environmentKey: key },
    dimensions: [
      {
        id: "persona", kind: "persona", label: "Who",
        values: [
          { id: "free_metro", label: "Free metro", traits: { plan: "free", city_tier: "metro" }, description: "Free plan users in metro cities", segments: ["Free metro users"] },
          { id: "vip_beta", label: "VIP beta", traits: { plan: "pro", beta_opt_in: true }, description: "Beta testers who opted in to VIP", segments: ["VIP beta"] },
          { id: "pro_member", label: "Pro member", traits: { plan: "pro" }, description: "Pro plan members", segments: ["Pro members"] },
        ],
      },
      {
        id: "checkout_flow", kind: "flag", label: "Checkout flow", feature: "checkout_flow", experiment: "Checkout flow A/B/C",
        description: "Which checkout a customer sees.",
        values: [
          { id: "classic", label: "Classic", enabled: true, value: "classic", control: true },
          { id: "express_sheet", label: "Express sheet", enabled: true, value: "express_sheet" },
          { id: "split_pay", label: "Split pay", enabled: true, value: "split_pay" },
        ],
      },
      {
        id: "delivery_eta_mode", kind: "flag", label: "Delivery estimate", feature: "delivery_eta_mode",
        values: [
          { id: "standard", label: "Standard estimate", enabled: true, value: '{"mode":"standard"}', control: true },
          { id: "live_map", label: "Live map", enabled: true, value: '{"mode":"live_map"}' },
        ],
      },
    ],
    viewport: VIEW_DESKTOP,
    extraTiles: [{ viewport: VIEW_MOBILE, picks: "baseline" }],
    flows,
    strategy: { mode: "auto", exhaustiveMax: 6 },
    assertions: { failOnHttp5xx: true, failOnConsoleError: false, stepTimeoutMs: 5000 },
  };
}

// ---------------------------------------------------------------- local planner (greedy pairwise)

export function localPlan(matrix, runId = "preview") {
  const dims = matrix.dimensions;
  const sizes = dims.map((d) => d.values.length);
  const total = sizes.reduce((a, b) => a * b, 1);
  let rows = [[]];
  for (const size of sizes) rows = rows.flatMap((r) => Array.from({ length: size }, (_, i) => [...r, i]));
  const baseline = dims.map((d) => Math.max(0, d.kind === "flag" ? d.values.findIndex((v) => v.control) : 0));
  const mode = matrix.strategy?.mode ?? "auto";
  const strategy = mode === "exhaustive" || (mode === "auto" && total <= (matrix.strategy?.exhaustiveMax ?? 6)) ? "exhaustive" : "pairwise";
  let chosen;
  if (strategy === "exhaustive") chosen = rows;
  else {
    const pairs = (row) => { const out = []; for (let i = 0; i < row.length; i++) for (let j = i + 1; j < row.length; j++) out.push(`${i}:${row[i]}|${j}:${row[j]}`); return out; };
    const need = new Set(rows.flatMap(pairs));
    chosen = [baseline];
    pairs(baseline).forEach((p) => need.delete(p));
    while (need.size) {
      let best = rows[0], gain = -1;
      for (const r of rows) { const g = pairs(r).filter((p) => need.has(p)).length; if (g > gain) { best = r; gain = g; } }
      chosen.push(best); pairs(best).forEach((p) => need.delete(p));
    }
  }
  const slotFor = (row, viewport, index, extra) => {
    const picks = {}, traits = {}, flagOverrides = {}, labels = [];
    dims.forEach((d, i) => {
      const v = d.values[row[i]];
      picks[d.id] = v.id; labels.push(v.label);
      if (d.kind === "persona") Object.assign(traits, v.traits);
      else flagOverrides[d.feature] = { enabled: v.enabled !== false, ...(v.value !== undefined ? { value: v.value } : {}) };
    });
    return { id: `slot_${index}`, label: labels.join(" · "), picks, traits, flagOverrides, viewport, baseline: row.every((x, i) => x === baseline[i]) && !extra, extra };
  };
  const slots = chosen.map((r, i) => slotFor(r, matrix.viewport, i + 1, false));
  for (const e of matrix.extraTiles ?? []) {
    const row = e.picks === "baseline" ? baseline : dims.map((d, i) => Math.max(0, d.values.findIndex((v) => v.id === e.picks[d.id])) || baseline[i]);
    slots.push(slotFor(row, e.viewport, slots.length + 1, true));
  }
  return { runId, matrixName: matrix.name, strategy, totalCombinations: total, slots };
}

// ---------------------------------------------------------------- fake Flagsmith admin API

/**
 * A fake Flagsmith with realistic admin payloads (organisations, projects, environments, webhooks).
 * `catalog` is also served at /__fake/catalog/<key> for FakeAdmin.describeEnvironment.
 */
export async function startFakeFlagsmith({ token = "good-token", catalog = sampleCatalog(), webhookStatus = 201 } = {}) {
  const requests = [];
  const webhooks = [];
  const env = { id: catalog.environment.id, name: catalog.environment.name, api_key: catalog.environment.apiKey, project: catalog.environment.projectId };
  const page = (results) => ({ count: results.length, next: null, previous: null, results });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://x");
    requests.push({ method: req.method, path: url.pathname, search: url.search, auth: req.headers.authorization, body });
    const reply = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (!/^(Token|Api-Key) /.test(req.headers.authorization ?? "") || !String(req.headers.authorization).endsWith(` ${token}`)) return reply(401, { detail: "Invalid token." });
    const p = url.pathname.replace(/^\/api\/v1/, "");
    if (req.method === "GET" && p === "/organisations/") return reply(200, page([{ id: 1, name: "Acme" }]));
    if (req.method === "GET" && p === "/projects/") return reply(200, [{ id: 10, name: catalog.environment.projectName ?? "Acme Shop", organisation: 1 }]);
    if (req.method === "GET" && p === "/environments/") return reply(200, page([env]));
    const hooksPath = `/environments/${env.api_key}/webhooks/`;
    if (req.method === "GET" && p === hooksPath) return reply(200, webhooks);
    if (req.method === "POST" && p === hooksPath) {
      const parsed = JSON.parse(body || "{}");
      const created = { id: webhooks.length + 1, ...parsed };
      if (webhookStatus === 201) webhooks.push(created);
      return reply(webhookStatus, created);
    }
    const one = req.method === "PUT" && p.startsWith(hooksPath) ? webhooks.find((w) => `${hooksPath}${w.id}/` === p) : null;
    if (one) { Object.assign(one, JSON.parse(body || "{}")); return reply(200, one); }
    if (req.method === "GET" && p === `/__fake/catalog/${env.api_key}`) return reply(200, catalog);
    return reply(404, { detail: "Not found." });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/api/v1`;
  return { url, token, requests, webhooks, catalog, close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); } };
}

/** The slice of FlagsmithAdmin the Studio uses, talking to startFakeFlagsmith(). */
export class FakeAdmin {
  constructor({ apiUrl, token }) { this.apiUrl = apiUrl.replace(/\/+$/, ""); this.token = token; }
  async get(route) {
    let res;
    try { res = await fetch(`${this.apiUrl}/${route}`, { headers: { authorization: `Token ${this.token}` }, signal: AbortSignal.timeout(3000) }); }
    catch (error) { const e = new Error(`${error.message}`); e.reason = "unreachable"; throw e; }
    if (res.status === 401) { const e = new Error("Flagsmith rejected the token."); e.reason = "unauthorized"; throw e; }
    if (!res.ok) throw new Error(`Flagsmith returned ${res.status} for ${route}`);
    const json = await res.json();
    return Array.isArray(json) ? json : json.results ?? json;
  }
  async check() {
    try { return { ok: true, organisations: await this.get("organisations/") }; }
    catch (error) { return { ok: false, reason: error.reason ?? "error", message: error.message }; }
  }
  async listProjects() { return (await this.get("projects/")).map((p) => ({ id: p.id, name: p.name, organisation: p.organisation })); }
  async listEnvironments(projectId) { return (await this.get(`environments/?project=${projectId}`)).map((e) => ({ id: e.id, name: e.name, apiKey: e.api_key, projectId: e.project })); }
  async resolveEnvironment(ref) {
    const projects = await this.listProjects();
    const project = projects.find((p) => String(p.id) === String(ref.project) || p.name === ref.project) ?? projects[0];
    const envs = await this.listEnvironments(project.id);
    const found = envs.find((e) => String(e.id) === String(ref.environment) || e.name === ref.environment || e.apiKey === (ref.environmentKey ?? ref.environment)) ?? envs[0];
    return { ...found, projectName: project.name };
  }
  async describeEnvironment(key) { return this.get(`__fake/catalog/${key}`); }
}

// ---------------------------------------------------------------- fake engine, history, report

export function buildReport(plan, { flowId = "checkout", runId = plan.runId, failWhen, startedAt = new Date().toISOString(), box = { x: 24, y: 640, width: 332, height: 96 } } = {}) {
  const isFailing = failWhen ?? ((s) => s.picks.persona === "free_metro" && s.picks.checkout_flow === "express_sheet");
  const steps = ["goto", "click", "click", "click", "expectVisible"];
  const results = plan.slots.map((slot) => {
    const failed = isFailing(slot);
    const stepResults = steps.map((action, index) => ({
      index, action, label: ["Open the home page", "Add to cart", "Checkout", "Place order", "Order confirmed"][index],
      status: failed ? (index < 3 ? "passed" : index === 3 ? "failed" : "skipped") : "passed", durationMs: 120,
    }));
    const failureBox = typeof box === "function" ? box(slot) : box;
    return {
      slotId: slot.id, flowId, status: failed ? "failed" : "passed", startedAt, durationMs: 1800,
      steps: stepResults,
      ...(failed ? { failure: {
        kind: "obstructed", caption: "Loyalty upsell bar covers the Place order button.", stepIndex: 3,
        selector: '[data-testid="place-order"]', interceptedBy: "Loyalty upsell bar", detail: "locator.click: element intercepts pointer events", ...(failureBox ? { box: failureBox } : {}),
      } } : {}),
      quarantine: { eventBatchesBlocked: 2, identitiesForcedTransient: 3, writesForwarded: 0 },
    };
  });
  const failedSlots = results.filter((r) => r.status === "failed");
  return {
    runId, flowId, startedAt, finishedAt: new Date().toISOString(), plan: { ...plan, runId }, results,
    quarantine: { eventBatchesBlocked: results.length * 2, identitiesForcedTransient: results.length * 3, writesForwarded: 0 },
    verification: { checkedAt: new Date().toISOString(), previewIdentitiesStored: 0, experimentEventsDelta: 0 },
    ...(failedSlots.length ? { experimentImpacts: [{
      experimentId: 3, experimentName: "Checkout flow A/B/C", featureName: "checkout_flow", status: "running",
      variant: "express_sheet", variantLabel: "Express sheet", variantWeight: 40,
      affectedPersonas: ["Free metro"], affectedSlotIds: failedSlots.map((r) => r.slotId), metricNames: ["order_placed"], severity: "invalidates",
      message: 'Free metro users in the "Express sheet" variant of "Checkout flow A/B/C" cannot place an order. Around 40% of the experiment\'s traffic gets this variant, so order_placed will under-count it and the result cannot be trusted.',
    }] } : {}),
    summary: { passed: results.length - failedSlots.length, failed: failedSlots.length, errored: 0 },
  };
}

export class FakeEngine extends EventEmitter {
  /**
   * @param {{delayMs?: number, shots?: (slot, index, failed) => Buffer|Promise<Buffer>, artifactsDir?: string, failWhen?: Function, box?: object|Function|null, stepDelayMs?: number}} opts
   */
  constructor(opts = {}) {
    super();
    this.opts = { delayMs: 5, stepDelayMs: 0, ...opts };
    this.runs = [];
    this.holding = false;
    this._release = null;
    this.counter = 0;
  }
  state() { return { running: this.holding, queueLength: 0, activeRunId: null, lastReport: null, shimUrl: "http://fake-shim:4001" }; }
  hold() { this.holding = true; }
  release() { this.holding = false; this._release?.(); this._release = null; }
  run(matrix, runOptions = {}) {
    const runId = `run${++this.counter}`;
    const plan = localPlan(matrix, runId);
    this.runs.push({ matrix, options: runOptions, runId });
    this.emit("event", { type: "run_queued", runId, position: 1 });
    return (async () => {
      await new Promise((r) => setTimeout(r, this.opts.delayMs));
      const flowId = runOptions.flowId ?? matrix.flows[0].id;
      const startedAt = new Date().toISOString();
      this.emit("event", { type: "run_started", runId, plan, flowId });
      for (const s of plan.slots) this.emit("event", { type: "slot_status", runId, slotId: s.id, status: "queued" });
      if (this.holding) await new Promise((r) => { this._release = r; });
      const report = buildReport(plan, { flowId, runId, startedAt, failWhen: this.opts.failWhen, box: this.opts.box });
      for (const result of report.results) {
        this.emit("event", { type: "slot_status", runId, slotId: result.slotId, status: "running" });
        if (this.opts.stepDelayMs) await new Promise((r) => setTimeout(r, this.opts.stepDelayMs));
        for (const step of result.steps) {
          if (step.status === "skipped") continue;
          const shot = await this._shot(runId, result.slotId, step.index, plan.slots.find((s) => s.id === result.slotId), result.status === "failed");
          if (shot) {
            step.screenshot = shot;
            result.finalScreenshot = shot;
          }
          this.emit("event", { type: "slot_step", runId, slotId: result.slotId, step });
        }
        if (result.failure) this.emit("event", { type: "slot_failed", runId, slotId: result.slotId, failure: result.failure });
        this.emit("event", { type: "slot_status", runId, slotId: result.slotId, status: result.status });
      }
      this.emit("event", { type: "run_finished", runId, report });
      return report;
    })();
  }
  async _shot(runId, slotId, index, slot, failed) {
    if (!this.opts.shots || !this.opts.artifactsDir) return;
    const file = path.join(this.opts.artifactsDir, runId, slotId, `${index}.jpg`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, await this.opts.shots(slot, index, failed));
    return `/artifacts/${runId}/${slotId}/${index}.jpg`;
  }
}

export class MemoryHistory {
  constructor() { this.byApp = new Map(); }
  async save(appId, report) {
    const list = this.byApp.get(appId) ?? [];
    list.unshift(report); this.byApp.set(appId, list);
  }
  async list(appId, limit = 50) {
    return (this.byApp.get(appId) ?? []).slice(0, limit).map((r) => ({
      runId: r.runId, flowId: r.flowId, startedAt: r.startedAt, finishedAt: r.finishedAt, summary: r.summary,
      experimentSafe: r.quarantine.writesForwarded === 0 && (!r.verification || (r.verification.previewIdentitiesStored === 0 && r.verification.experimentEventsDelta === 0)),
      failingTiles: r.results.filter((x) => x.status !== "passed").map((x) => ({ slotId: x.slotId, label: r.plan.slots.find((s) => s.id === x.slotId)?.label ?? x.slotId, caption: x.failure?.caption ?? "" })),
    }));
  }
  async get(appId, runId) { return (this.byApp.get(appId) ?? []).find((r) => r.runId === runId) ?? null; }
}

/** A `lib` for createStudio() built from the fakes above. */
export function fakeLib({ generate } = {}) {
  return {
    FlagsmithAdmin: FakeAdmin,
    RunHistory: MemoryHistory,
    generatePlan: localPlan,
    parseMatrix: (m) => { if (!m || !Array.isArray(m.dimensions) || !m.dimensions.length) throw new Error("dimensions: at least one dimension is required"); return m; },
    parseFlows: (flows) => { if (!Array.isArray(flows) || flows.some((f) => !f.id || !f.steps?.length)) throw new Error("each flow needs an id and at least one step"); return flows; },
    generateMatrix: generate ?? (async ({ appUrl, environmentKey, flows, mobile, name }) => {
      const matrix = sampleMatrix({ appUrl, key: environmentKey, flows });
      matrix.name = name ?? matrix.name;
      if (mobile === false) matrix.extraTiles = [];
      return { matrix, warnings: [], notes: ["Forced checkout_flow because it is in a running experiment."] };
    }),
    loadConfig: async () => { throw new Error("not used in tests"); },
    ConfigError: class ConfigError extends Error {},
    RunnerEngine: FakeEngine,
    missing: [],
  };
}

/** Minimal ResolvedConfig-shaped object for tests. */
export function fakeConfig({ apiUrl, token, apps = [], dataDir, publicUrl, studioToken } = {}) {
  return {
    baseDir: process.cwd(), dataDir,
    flagsmith: { apiUrl, adminApiUrl: apiUrl, adminToken: token, browserApiUrl: "http://localhost:8000/api/v1" },
    runner: { maxWorkers: 2 }, shimUrl: "http://127.0.0.1:1", // nothing listens: "shim not running"
    studio: { port: 0, publicUrl, token: studioToken }, apps,
  };
}
