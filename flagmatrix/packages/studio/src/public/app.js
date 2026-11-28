// FlagMatrix Studio: top bar, sidebar rail, hash router, live socket.
import { h, clear, icon, toast } from "./dom.js";
import { api } from "./api.js";
import { ago, formatDate } from "./format.js";
import { setupView } from "./views/setup.js";
import { flowView } from "./views/flow.js";
import { reviewView } from "./views/review.js";
import { homeView } from "./views/home.js";
import { runView } from "./views/run.js";
import { historyView } from "./views/history.js";

const state = { setup: null, apps: [], live: null, listeners: new Set(), cleanups: [] };
const main = document.getElementById("main");
const rail = document.getElementById("rail");
const topbarCrumbs = document.getElementById("topbar-crumbs");
const topbarStatus = document.getElementById("topbar-status");
const menuBtn = document.getElementById("menu-btn");
if (menuBtn) menuBtn.append(icon("menu", 16));

export const ctx = {
  state, main,
  api,
  toast,
  go(hash) { if (location.hash === hash) route(); else location.hash = hash; },
  async refresh() {
    state.setup = await api("/api/setup");
    state.apps = state.setup.apps;
    renderChrome();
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
  if (e.type === "hello") { if (e.active && !state.live) state.live = { ...blankRun(e.active), runId: e.active.runId }; renderChrome(); return notify(); }
  if (e.type === "flagsmith_change") { toast(`Flagsmith changed: ${e.summary}. Re-running the affected app.`); return; }
  if (!e.runId) return;
  if (e.type === "run_queued") { state.live = blankRun(e); renderChrome(); return notify(); }
  if (!state.live || state.live.runId !== e.runId) state.live = blankRun(e);
  const live = state.live;
  live.appId ??= e.appId;
  const slot = (id) => (live.slots[id] ??= { status: "queued", steps: [], failure: null, shot: null });
  switch (e.type) {
    case "run_started": live.plan = e.plan; live.tiles = e.tiles; live.flowId = e.flowId; for (const s of e.plan.slots) slot(s.id); renderChrome(); break;
    case "slot_status": slot(e.slotId).status = e.status; break;
    case "slot_step": { const s = slot(e.slotId); s.steps = [...s.steps.filter((x) => x.index !== e.step.index), e.step]; if (e.step.screenshot) s.shot = e.step.screenshot; break; }
    case "slot_failed": slot(e.slotId).failure = e.failure; break;
    case "run_finished": live.report = e.report; ctx.refresh().catch(() => {}); break;
    case "run_failed": live.error = e.message; ctx.refresh().catch(() => {}); break;
    default: return;
  }
  notify();
}

// ---- top bar & sidebar chrome ---------------------------------------------------------------
function appDot(app) {
  if (app.running || (state.live && state.live.appId === app.id && !state.live.report && !state.live.error)) return "run";
  const r = app.latestRun;
  if (!r) return "";
  return r.summary.failed + r.summary.errored > 0 ? "fail" : "pass";
}
function appMeta(app) {
  if (appDot(app) === "run") return "Running";
  const r = app.latestRun;
  if (!r) return app.hasMatrix ? "Not run" : "Setup";
  return ago(r.finishedAt ?? r.startedAt);
}
function appTitle(app) {
  if (appDot(app) === "run") return `${app.name}: run in progress`;
  const r = app.latestRun;
  if (!r) return app.hasMatrix ? `${app.name}: not run yet` : `${app.name}: needs setup`;
  const bad = r.summary.failed + r.summary.errored;
  const total = bad + r.summary.passed;
  return `${app.name}: ${bad ? `${bad} of ${total} failed` : `all ${total} passed`} · ${formatDate(r.finishedAt ?? r.startedAt)}`;
}

function parseRoute() {
  const parts = (location.hash.replace(/^#\/?/, "") || "").split("/").map(decodeURIComponent);
  return parts;
}

function renderTopbar(parts) {
  if (!topbarCrumbs || !topbarStatus) return;
  clear(topbarCrumbs);
  clear(topbarStatus);

  if (parts[0] === "setup" || (!state.apps.length && parts[0] !== "app")) {
    topbarCrumbs.append(h("span.crumb-cur", "Set up an app"));
  } else if (parts[0] === "app" && parts[1]) {
    const app = state.apps.find((a) => a.id === parts[1]);
    const sub = parts[2];
    const items = [];
    if (app?.flagsmith?.projectName) items.push(h("span.trunc", { title: app.flagsmith.projectName }, app.flagsmith.projectName));
    if (app?.flagsmith?.environmentName) items.push(h("span.trunc", { title: app.flagsmith.environmentName }, app.flagsmith.environmentName));
    const appLabel = app?.name ?? parts[1];
    const enc = encodeURIComponent(parts[1]);
    if (sub) {
      items.push(h("a", { href: `#/app/${enc}`, title: appLabel }, appLabel));
      const subName = sub === "run" ? (parts[3] === "live" ? "Live run" : "Run") : sub === "history" ? "History" : sub === "flow" ? "Edit flow" : sub === "review" ? "Review versions" : sub;
      items.push(h("span.crumb-cur", subName));
    } else {
      items.push(h("span.crumb-cur", { title: appLabel }, appLabel));
    }
    items.forEach((node, i) => {
      if (i > 0) topbarCrumbs.append(h("span.crumb-sep", { "aria-hidden": "true" }, "/"));
      topbarCrumbs.append(node);
    });
  } else if (state.apps[0]) {
    topbarCrumbs.append(h("span.crumb-cur", state.apps[0].name));
  }

  const s = state.setup;
  if (s) {
    const fsOk = s.flagsmith.status === "ok";
    const fsLabel = fsOk ? "Flagsmith connected" : s.flagsmith.status === "missing_token" ? "Token missing" : "Flagsmith offline";
    topbarStatus.append(
      h("span.conn-item", { title: s.flagsmith.apiUrl ?? "" }, h(`span.dot${fsOk ? ".pass" : ".fail"}`), h("span", fsLabel)),
      h("span.conn-item.conn-label-extra", { title: s.shim.url ?? "" }, h(`span.dot${s.shim.ok ? ".pass" : ""}`), h("span", s.shim.ok ? "Safe shim" : "Shim offline")),
    );
  }
}

function renderRail() {
  const parts = parseRoute();
  const current = parts[0] === "app" ? parts[1] : null;
  clear(rail).append(
    h("div.rail-inner",
      h("nav", { "aria-label": "Apps" },
        h("div.rail-section-label", "Apps"),
        state.apps.length
          ? h("ul.app-list", state.apps.map((a) => h("li",
            h("a.app-link", { href: `#/app/${encodeURIComponent(a.id)}`, "aria-current": a.id === current ? "page" : null, title: appTitle(a) },
              h(`span.dot${appDot(a) ? "." + appDot(a) : ""}`),
              h("span.app-name", a.name),
              h("span.app-meta.tabular", appMeta(a))))))
          : h("p.xs.muted", { style: { padding: "0 8px" } }, "No apps yet."),
      ),
      h("a.rail-add", { href: "#/setup" }, icon("plus", 14), state.apps.length ? "Add app" : "Set up an app")),
  );
  if (menuBtn) menuBtn.setAttribute("aria-expanded", String(document.body.classList.contains("nav-open")));
}

function renderChrome() {
  renderTopbar(parseRoute());
  renderRail();
}

function renderSkeleton() {
  return h("div.skeleton-wrap", { role: "status", "aria-label": "Loading Studio" },
    h("div.skel-head", h("div.skel.skel-title"), h("div.skel.skel-btn")),
    h("div.skel.skel-sub"),
    h("div.skel.skel-table"));
}

// ---- router ---------------------------------------------------------------------------------
async function route() {
  for (const fn of state.cleanups.splice(0)) fn();
  state.listeners.clear();
  document.body.classList.remove("nav-open");
  const parts = parseRoute();
  clear(main).append(renderSkeleton());
  try {
    if (!state.setup) await ctx.refresh();
    else ctx.refresh().then(renderChrome).catch(() => {});
    renderChrome();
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
    clear(main).append(h("div.empty", h("h1", "Something went wrong"), h("p", error.message), h("div", h("button.btn", { onclick: route }, "Try again"))));
  }
}
async function show(view, params) {
  const out = await view(ctx, params);
  clear(main);
  if (out) main.append(out);
  window.scrollTo(0, 0);
}

menuBtn?.addEventListener("click", () => {
  document.body.classList.toggle("nav-open");
  renderRail();
});
addEventListener("hashchange", () => { renderChrome(); route(); });
connect();
route();
