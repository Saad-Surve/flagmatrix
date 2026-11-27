// FlagMatrix Studio: shell, hash router, live socket.
import { h, clear, icon, toast } from "./dom.js";
import { api } from "./api.js";
import { ago } from "./format.js";
import { setupView } from "./views/setup.js";
import { flowView } from "./views/flow.js";
import { reviewView } from "./views/review.js";
import { homeView } from "./views/home.js";
import { runView } from "./views/run.js";
import { historyView } from "./views/history.js";

const state = { setup: null, apps: [], live: null, listeners: new Set(), cleanups: [] };
const main = document.getElementById("main");
const rail = document.getElementById("rail");

export const ctx = {
  state, main,
  api,
  toast,
  go(hash) { if (location.hash === hash) route(); else location.hash = hash; },
  async refresh() {
    state.setup = await api("/api/setup");
    state.apps = state.setup.apps;
    renderRail();
    return state.setup;
  },
  subscribe(fn) { state.listeners.add(fn); const off = () => state.listeners.delete(fn); state.cleanups.push(off); return off; },
  onLeave(fn) { state.cleanups.push(fn); },
};
const notify = () => { for (const fn of [...state.listeners]) fn(state.live); };

// ---- live socket ----------------------------------------------------------------------------
let retry = 800;
function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => { retry = 800; };
  ws.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch { /* ignore malformed */ } };
  ws.onclose = () => { setTimeout(connect, retry); retry = Math.min(retry * 2, 8000); };
}
function blankRun(e) { return { appId: e.appId, runId: e.runId, flowId: e.flowId, plan: null, tiles: null, slots: {}, report: null, error: null, startedAt: Date.now() }; }
function onEvent(e) {
  if (e.type === "hello") { if (e.active && !state.live) state.live = { ...blankRun(e.active), runId: e.active.runId }; renderRail(); return notify(); }
  if (e.type === "flagsmith_change") { toast(`Flagsmith changed: ${e.summary}. Re-running the affected app.`); return; }
  if (!e.runId) return;
  if (e.type === "run_queued") { state.live = blankRun(e); renderRail(); return notify(); }
  if (!state.live || state.live.runId !== e.runId) state.live = blankRun(e);
  const live = state.live;
  live.appId ??= e.appId;
  const slot = (id) => (live.slots[id] ??= { status: "queued", steps: [], failure: null, shot: null });
  switch (e.type) {
    case "run_started": live.plan = e.plan; live.tiles = e.tiles; live.flowId = e.flowId; for (const s of e.plan.slots) slot(s.id); renderRail(); break;
    case "slot_status": slot(e.slotId).status = e.status; break;
    case "slot_step": { const s = slot(e.slotId); s.steps = [...s.steps.filter((x) => x.index !== e.step.index), e.step]; if (e.step.screenshot) s.shot = e.step.screenshot; break; }
    case "slot_failed": slot(e.slotId).failure = e.failure; break;
    case "run_finished": live.report = e.report; ctx.refresh().catch(() => {}); setTimeout(() => ctx.refresh().catch(() => {}), 1500); break;
    case "run_failed": live.error = e.message; ctx.refresh().catch(() => {}); break;
    default: return;
  }
  notify();
}

// ---- rail -----------------------------------------------------------------------------------
function appDot(app) {
  if (app.running || (state.live && state.live.appId === app.id && !state.live.report && !state.live.error)) return "run";
  const r = app.latestRun;
  if (!r) return "";
  return r.summary.failed + r.summary.errored > 0 ? "fail" : "pass";
}
function appSub(app) {
  if (appDot(app) === "run") return "Running now";
  const r = app.latestRun;
  if (!r) return app.hasMatrix ? "Not run yet" : "Needs setup";
  const bad = r.summary.failed + r.summary.errored;
  return `${bad ? `${bad} of ${bad + r.summary.passed} failed` : "All passed"}, ${ago(r.finishedAt ?? r.startedAt)}`;
}
function renderRail() {
  const current = location.hash.match(/^#\/app\/([^/]+)/)?.[1];
  const s = state.setup;
  clear(rail).append(
    h("a.brand", { href: "#/" }, h("span.brand-mark", { "aria-hidden": "true" }, Array.from({ length: 9 }, () => h("i"))), "FlagMatrix"),
    h("nav", { "aria-label": "Apps" },
      h("div.rail-label", "Apps"),
      state.apps.length ? h("ul.app-list", state.apps.map((a) => h("li", h("a.app-link", { href: `#/app/${encodeURIComponent(a.id)}`, "aria-current": a.id === current ? "page" : null },
        h(`span.dot${appDot(a) ? "." + appDot(a) : ""}`), h("span", h("div.app-name", a.name), h("div.app-sub", appSub(a))))))) : h("p.app-sub", { style: { padding: "0 8px" } }, "No apps yet."),
    ),
    h("a.btn.small.rail-add", { href: "#/setup" }, icon("plus", 14), state.apps.length ? "Add an app" : "Set up an app"),
    h("div.rail-foot",
      s ? h("div.row", h(`span.dot${s.flagsmith.status === "ok" ? ".pass" : ".fail"}`), s.flagsmith.status === "ok" ? "Flagsmith connected" : "Flagsmith not connected") : null,
      s ? h("div.row", h(`span.dot${s.shim.ok ? ".pass" : ""}`), s.shim.ok ? "Safe shim running" : "Safe shim not reachable") : null),
  );
  const open = document.getElementById("menu-btn");
  if (open) open.setAttribute("aria-expanded", String(document.body.classList.contains("nav-open")));
}

// ---- router ---------------------------------------------------------------------------------
async function route() {
  for (const fn of state.cleanups.splice(0)) fn();
  state.listeners.clear();
  document.body.classList.remove("nav-open");
  const parts = (location.hash.replace(/^#\/?/, "") || "").split("/").map(decodeURIComponent);
  clear(main).append(h("div.loading", h("span.spinner"), "Loading"));
  try {
    if (!state.setup) await ctx.refresh();
    else ctx.refresh().then(renderRail).catch(() => {});
    renderRail();
    let view;
    if (parts[0] === "setup") view = setupView;
    else if (parts[0] === "app" && parts[1]) {
      const id = parts[1];
      view = parts[2] === "flow" ? flowView : parts[2] === "review" ? reviewView : parts[2] === "run" ? runView : parts[2] === "history" ? historyView : homeView;
      return await show(view, { id, runId: parts[3] });
    } else if (!state.apps.length) {
      view = setupView;
    } else {
      return ctx.go(`#/app/${encodeURIComponent((state.live?.appId && state.apps.some((a) => a.id === state.live.appId)) ? state.live.appId : state.apps[0].id)}`);
    }
    await show(view, {});
  } catch (error) {
    clear(main).append(h("div.empty", h("h1", "Something went wrong"), h("p", error.message), h("button.btn", { onclick: route }, "Try again")));
  }
}
async function show(view, params) {
  const out = await view(ctx, params);
  clear(main);
  if (out) main.append(out);
  window.scrollTo(0, 0);
}

document.getElementById("menu-btn")?.addEventListener("click", () => {
  document.body.classList.toggle("nav-open");
  renderRail();
});
addEventListener("hashchange", () => { renderRail(); route(); });
connect();
route();
