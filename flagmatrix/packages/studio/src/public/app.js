const $ = (id) => document.getElementById(id);
const grid = $("matrix-grid"), runBtn = $("run");
const STRATEGY_NAMES = { pairwise: "Smart Matrix pairwise", exhaustive: "Exhaustive" };

let plan = null;            // { runId, matrixName, strategy, totalCombinations, slots, dimensions }
let tiles = new Map();      // slotId -> { status, steps[], screenshot, failure }
let running = false;
let finishedRunId = null;
let ws = null, wsOpen = false;
let openSlot = null, selectedStep = null;
let impacts = [];           // report.experimentImpacts (Experiment integrity)
let apps = [];              // [{ id, label, publicUrl }] from /api/config
let currentApp = null;      // selected app id
let flowLabel = "Flow", flowId = null;
const snapshots = new Map(); // appId -> last finished run (tiles, impacts, subtitle) so switching back keeps results
let rerunHint = null;       // app id announced by a flagsmith_change message
const runLabel = () => `▶  Run ${flowLabel.replace(/^run\s+/i, "")} Across All`;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const opts = () => ({ strategy: $("strategy").value, mobile: $("mobile").checked, app: currentApp });
const blank = () => ({ status: "queued", steps: [], screenshot: null, failure: null });

function toast(text) { const n = $("toast"); n.textContent = text; n.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => n.classList.remove("show"), 4000); }
function showError(m) { $("error").textContent = m; $("error").style.display = "block"; }
function clearError() { $("error").style.display = "none"; }

async function loadPlan() {
  const { strategy, mobile, app } = opts();
  try {
    const res = await fetch(`/api/plan?strategy=${strategy}&mobile=${mobile ? 1 : 0}${app ? `&app=${encodeURIComponent(app)}` : ""}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.message || body.error);
    setPlan(body);
    resetTiles();
    restoreSnapshot();
    clearError();
  } catch (e) { showError("Could not load plan: " + (e.message || e)); }
}

function setPlan(p) {
  plan = p;
  if (p.flows?.length) { flowId = p.flows[0].id; flowLabel = p.flows[0].label; if (!running) runBtn.textContent = runLabel(); }
  $("stat-dims").textContent = String(p.dimensions?.filter((d) => d.kind === "flag").length ?? "—");
  $("stat-plan").textContent = p.strategy === "pairwise" ? "Smart Matrix" : "Exhaustive";
  $("plan-summary").innerHTML = `<strong>${p.totalCombinations}</strong> combinations → <strong>${p.slots.length}</strong> tiles · ${STRATEGY_NAMES[p.strategy] ?? esc(p.strategy)}`;
  $("grid-title").textContent = `${p.matrixName} · ${p.strategy} coverage`;
}

function resetTiles() {
  tiles = new Map(plan.slots.map((s) => [s.id, blank()]));
  setImpacts([]);
  setProgress(); render();
}

function setProgress() {
  const n = plan?.slots.length ?? 0;
  const done = [...tiles.values()].filter((t) => ["passed", "failed", "error"].includes(t.status)).length;
  $("stat-progress").textContent = running ? `${done} / ${n} done` : done ? `${done} / ${n} done` : "Ready";
}

function chipsFor(slot) {
  const dims = plan?.dimensions ?? [];
  return Object.entries(slot.picks ?? {}).map(([dimId, valId]) => {
    const d = dims.find((x) => x.id === dimId);
    const v = d?.values.find((x) => x.id === valId);
    return `<span class="chip"><em>${esc(d?.label ?? dimId)}</em> ${esc(v?.label ?? valId)}</span>`;
  }).join("");
}

const skewedSlots = () => new Set(impacts.flatMap((i) => i.affectedSlotIds ?? []));
const SKEW_CHIP = '<span class="chip skew" title="A running experiment variant is broken in this tile">Skews experiment</span>';

function setImpacts(list) { impacts = Array.isArray(list) ? list : []; renderIntegrity(); }
function renderIntegrity() {
  const el = $("integrity");
  if (!impacts.length) { el.hidden = true; el.innerHTML = ""; return; }
  const labelOf = (id) => plan?.slots.find((s) => s.id === id)?.label ?? id;
  el.className = "integrity" + (impacts.some((i) => i.severity === "invalidates") ? "" : " degrades");
  el.innerHTML = `<div class="integrity-head"><span class="integrity-icon">!</span><div><h2>Experiment integrity</h2><p>A running Flagsmith experiment is being skewed by what this run found.</p></div></div>`
    + impacts.map((i) => `<div class="impact ${esc(i.severity)}"><div class="impact-msg">${esc(i.message)}</div>
<div class="impact-meta"><span class="sev">${i.severity === "invalidates" ? "Invalidates results" : "Degrades results"}</span><span>${esc(i.experimentName)}</span><span>${esc(i.variantLabel)}${i.variantWeight != null ? ` · ${esc(i.variantWeight)}% of traffic` : ""}</span>${(i.metricNames ?? []).map((m) => `<span class="metric">${esc(m)}</span>`).join("")}</div>
<div class="impact-tiles">${(i.affectedSlotIds ?? []).map((id) => `<button type="button" class="impact-tile" data-slot="${esc(id)}">${esc(labelOf(id))}</button>`).join("")}</div></div>`).join("");
  el.hidden = false;
}
$("integrity").addEventListener("click", (e) => { const b = e.target.closest("button[data-slot]"); if (b) openModal(b.dataset.slot); });

function statusLabel(s) { return { passed: "Passed", failed: "Failed", error: "Error", running: "Running", queued: "Queued" }[s] ?? s; }
function viewportLabel(slot) { const v = slot.viewport; return v ? `${v.label ?? v.id} · ${v.width} × ${v.height}` : ""; }
function shotHtml(src, slot) {
  return src ? `<img loading="lazy" src="${esc(src)}" alt="Screenshot for ${esc(slot.label)}">`
    : `<div class="screen-empty"><div><span class="mini">🍔</span>Run the flow to render this isolated preview</div></div>`;
}
function stepChip(s) { return `<span class="step ${s.status === "passed" ? "ok" : s.status === "failed" ? "bad" : ""}">${esc(s.label || s.action)}</span>`; }

function render() {
  const n = plan?.slots.length ?? 0;
  grid.className = "matrix-grid " + (n >= 10 ? "many" : n >= 5 ? "cols-3" : "cols-2");
  if (!n) { grid.innerHTML = '<div class="empty">No tiles in this plan.</div>'; return; }
  grid.innerHTML = "";
  const skewed = skewedSlots();
  for (const slot of plan.slots) {
    const t = tiles.get(slot.id) ?? blank();
    const el = document.createElement("button");
    el.type = "button"; el.className = `tile ${t.status}`; el.dataset.slot = slot.id;
    const badges = (slot.viewport?.isMobile ? '<span class="badge">MOBILE</span>' : slot.extra ? '<span class="badge">EXTRA</span>' : "") + (slot.baseline ? '<span class="badge base">BASELINE</span>' : "");
    el.innerHTML = `<div class="tile-top"><div class="tile-title"><b title="${esc(slot.label)}">${esc(slot.label)}</b><small>${esc(slot.id)} · ${esc(viewportLabel(slot))}</small></div><span class="status ${t.status}">${statusLabel(t.status)}</span></div>
<div class="screen">${shotHtml(t.screenshot, slot)}<div class="badges">${badges}</div></div>
<div class="tile-bottom"><div class="chips">${chipsFor(slot)}${skewed.has(slot.id) ? SKEW_CHIP : ""}</div>${t.failure ? `<div class="failure"><span>⚠</span><span>${esc(t.failure.caption)}</span></div>` : ""}<div class="flow-steps">${t.steps.map(stepChip).join("")}</div></div>`;
    el.addEventListener("click", () => openModal(slot.id));
    grid.append(el);
  }
  if (openSlot) renderModal();
}

/* ---------- modal ---------- */
function openModal(id) { openSlot = id; selectedStep = null; $("modal").hidden = false; renderModal(); }
function closeModal() { openSlot = null; $("modal").hidden = true; }
function renderModal() {
  const slot = plan?.slots.find((s) => s.id === openSlot); if (!slot) return closeModal();
  const t = tiles.get(slot.id) ?? blank();
  const step = selectedStep != null ? t.steps.find((s) => s.index === selectedStep) : null;
  $("m-shot").innerHTML = shotHtml(step?.screenshot ?? t.screenshot, slot);
  $("m-title").textContent = slot.label; $("m-sub").textContent = `${slot.id} · ${viewportLabel(slot)}`;
  $("m-status").className = "status " + t.status; $("m-status").textContent = statusLabel(t.status);
  $("m-picks").innerHTML = chipsFor(slot) + (skewedSlots().has(slot.id) ? SKEW_CHIP : "");
  const f = t.failure;
  $("m-failure").innerHTML = f ? `<div class="failure"><span>⚠</span><span>${esc(f.caption)}<div class="detail">${esc(f.kind)}${f.detail ? " · " + esc(f.detail) : ""}${f.selector ? " · " + esc(f.selector) : ""}${f.interceptedBy ? " · covered by " + esc(f.interceptedBy) : ""}</div></span></div>` : "";
  $("m-steps").innerHTML = t.steps.length ? t.steps.map((s) =>
    `<li class="${s.status === "passed" ? "ok" : s.status === "failed" ? "bad" : ""} ${s.index === selectedStep ? "sel" : ""}" data-i="${s.index}">${s.status === "passed" ? "✓" : s.status === "failed" ? "✕" : "·"} ${esc(s.label || s.action)}<small>${s.durationMs != null ? s.durationMs + " ms" : ""}</small></li>`).join("")
    : '<li style="cursor:default">No steps yet</li>';
}
$("m-steps").addEventListener("click", (e) => { const li = e.target.closest("li[data-i]"); if (li) { selectedStep = Number(li.dataset.i); renderModal(); } });
$("m-close").addEventListener("click", closeModal);
$("modal").addEventListener("click", (e) => { if (e.target === $("modal")) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && openSlot) closeModal(); });

/* ---------- safety badge ---------- */
function setSafety({ blocked, writes, danger, note, writesText }) {
  if (blocked != null) $("blocked").textContent = String(blocked);
  $("writes").textContent = writesText ?? `${writes ?? 0} QA writes`;
  $("safe-bar").classList.toggle("danger", !!danger);
  $("safe-icon").textContent = danger ? "!" : "✓";
  $("stat-safe").textContent = danger ? "! Review writes" : "✓ Protected";
  $("stat-safe").className = danger ? "danger" : "safe";
  if (note) $("safe-note").textContent = note;
}
const SAFE_IDLE = { blocked: 0, writes: 0, danger: false, note: "Transient preview identities · experiment metadata stripped" };

/* ---------- live events (CONTRACTS §6) ---------- */
function applyEvent(ev) {
  switch (ev.type) {
    case "run_queued": $("grid-subtitle").textContent = `Queued (position ${ev.position})…`; break;
    case "run_started":
      running = true; finishedRunId = null; clearError();
      { const same = plan?.matrixName === ev.plan.matrixName;
        setPlan({ ...ev.plan, dimensions: same ? plan.dimensions : [], flows: same ? plan.flows : undefined });
        if (!same) refreshDimensions(); }
      resetTiles(); setSafety(SAFE_IDLE);
      $("grid-subtitle").textContent = "Each tile runs in its own browser context";
      runBtn.disabled = true; runBtn.textContent = "◌  Running isolated previews…"; setAppSwitchDisabled(true);
      break;
    case "slot_status": { const t = tiles.get(ev.slotId); if (t) { t.status = ev.status; setProgress(); render(); } break; }
    case "slot_step": {
      const t = tiles.get(ev.slotId); if (!t) break;
      t.steps = [...t.steps.filter((s) => s.index !== ev.step.index), ev.step].sort((a, b) => a.index - b.index);
      if (ev.step.screenshot) t.screenshot = ev.step.screenshot;
      render(); break;
    }
    case "slot_failed": { const t = tiles.get(ev.slotId); if (t) { t.failure = ev.failure; t.status = t.status === "error" ? "error" : "failed"; setProgress(); render(); } break; }
    case "quarantine": {
      const tot = ev.total ?? {};
      setSafety({ blocked: tot.eventBatchesBlocked ?? 0, writes: tot.writesForwarded ?? 0, danger: (tot.writesForwarded ?? 0) > 0, note: "Shim-observed so far · verification runs after the flow" });
      break;
    }
    case "run_finished": finishRun(ev.report); break;
    case "flagsmith_change": onFlagsmithChange(ev); break;
  }
}

function finishRun(report) {
  if (!report || finishedRunId === report.runId) return;
  finishedRunId = report.runId; running = false;
  for (const r of report.results ?? []) {
    const t = tiles.get(r.slotId); if (!t) continue;
    t.status = r.status; if (r.failure) t.failure = r.failure;
    if (r.steps?.length) t.steps = r.steps;
    if (r.finalScreenshot) t.screenshot = r.finalScreenshot;
  }
  const q = report.quarantine ?? {}, v = report.verification;
  const bad = (q.writesForwarded ?? 0) > 0 || (v && (v.previewIdentitiesStored > 0 || v.experimentEventsDelta > 0));
  setSafety({
    blocked: q.eventBatchesBlocked ?? 0, danger: bad,
    writesText: bad ? `${q.writesForwarded ?? 0} writes forwarded${v ? ` · ${v.previewIdentitiesStored} identities stored` : ""}` : v ? "0 QA writes" : `0 writes forwarded (shim-observed)`,
    note: v ? "Verified: 0 preview identities stored" + (bad ? " — FAILED, see report" : "") : "Shim-observed only · not verified against Flagsmith (no admin credentials)",
  });
  if (v && !bad) $("safe-note").textContent = "Verified: 0 preview identities stored";
  const s = report.summary ?? {}, issues = (s.failed ?? 0) + (s.errored ?? 0);
  $("grid-subtitle").textContent = `${s.passed ?? 0} passed · ${issues} need attention`;
  runBtn.disabled = false; runBtn.textContent = runLabel();
  setAppSwitchDisabled(false);
  setImpacts(report.experimentImpacts);
  setProgress(); render();
  snapshots.set(currentApp, { matrixName: plan?.matrixName, n: plan?.slots.length, tiles: new Map([...tiles].map(([k, v]) => [k, { ...v }])), impacts: [...impacts], subtitle: $("grid-subtitle").textContent, plan,
    safety: { text: $("stat-safe").textContent, cls: $("stat-safe").className, note: $("safe-note").textContent, writes: $("writes").textContent, blocked: $("blocked").textContent, danger: $("safe-bar").classList.contains("danger") } });
  const skew = impacts.length ? ` · ${impacts.length} experiment variant${impacts.length === 1 ? "" : "s"} skewed` : "";
  toast(issues ? `Found ${issues} issue${issues === 1 ? "" : "s"} · inspect red tiles${skew}` : `All ${s.passed} ${flowLabel.toLowerCase()} previews passed`);
}

/* ---------- apps ---------- */
function renderAppSwitch() {
  const el = $("app-switch");
  el.hidden = apps.length < 2; el.previousElementSibling.hidden = apps.length < 2; el.nextElementSibling.hidden = apps.length < 2;
  el.innerHTML = apps.map((a) => `<button type="button" role="tab" data-app="${esc(a.id)}" class="${a.id === currentApp ? "active" : ""}" aria-selected="${a.id === currentApp}">${esc(a.label)}</button>`).join("");
  const app = apps.find((a) => a.id === currentApp);
  if (app?.publicUrl) $("link-app").href = app.publicUrl;
  $("link-app").textContent = `Open ${app?.label ?? "demo"} app ↗`;
}
function setAppSwitchDisabled(disabled) { for (const b of $("app-switch").querySelectorAll("button")) b.disabled = disabled; }
async function selectApp(id, { force = false } = {}) {
  if (!apps.some((a) => a.id === id) || (id === currentApp && !force)) return;
  currentApp = id;
  try { localStorage.setItem("flagmatrix.app", id); } catch { /* storage unavailable */ }
  renderAppSwitch(); closeModal(); setSafety(SAFE_IDLE); clearError();
  $("grid-subtitle").textContent = "Click a tile for the full screenshot and step list";
  if (!running) await loadPlan();
}
function restoreSnapshot() {
  const snap = snapshots.get(currentApp);
  if (!snap || running || snap.matrixName !== plan?.matrixName || snap.n !== plan?.slots.length) return;
  tiles = new Map([...snap.tiles].map(([k, v]) => [k, { ...v }]));
  impacts = snap.impacts; renderIntegrity();
  $("grid-subtitle").textContent = snap.subtitle;
  const f = snap.safety; $("stat-safe").textContent = f.text; $("stat-safe").className = f.cls; $("safe-note").textContent = f.note;
  $("writes").textContent = f.writes; $("blocked").textContent = f.blocked; $("safe-bar").classList.toggle("danger", f.danger);
  $("safe-icon").textContent = f.danger ? "!" : "✓";
  setProgress(); render();
}
async function refreshDimensions() {
  try {
    const { strategy, mobile, app } = opts();
    const body = await (await fetch(`/api/plan?strategy=${strategy}&mobile=${mobile ? 1 : 0}&app=${encodeURIComponent(app)}`)).json();
    if (plan && body.dimensions) { plan = { ...plan, dimensions: body.dimensions, flows: body.flows }; setPlan(plan); render(); }
  } catch { /* labels fall back to ids */ }
}
function onFlagsmithChange(ev) {
  toast(`Flagsmith changed: ${ev.summary} — re-running…`);
  const target = ev.apps?.[0];
  if (target && target !== currentApp && apps.some((a) => a.id === target)) {
    // follow the re-run: select the app without reloading the plan (run_started supplies it)
    currentApp = target; renderAppSwitch();
    try { localStorage.setItem("flagmatrix.app", target); } catch { /* storage unavailable */ }
  }
  setAppSwitchDisabled(true);
  clearTimeout(onFlagsmithChange.t); onFlagsmithChange.t = setTimeout(() => { if (!running) setAppSwitchDisabled(false); }, 15000);
}
$("app-switch").addEventListener("click", (e) => { const b = e.target.closest("button[data-app]"); if (b && !running) selectApp(b.dataset.app); });

/* ---------- websocket ---------- */
function connectWs() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  try { ws = new WebSocket(`${proto}://${location.host}/ws`); } catch { return; }
  ws.onopen = () => { wsOpen = true; };
  ws.onmessage = (m) => { try { applyEvent(JSON.parse(m.data)); } catch { /* ignore malformed */ } };
  ws.onclose = () => { wsOpen = false; setTimeout(connectWs, 2000); };
  ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
}

async function checkRunner() {
  try { const r = await fetch("/api/state"); if (!r.ok) throw 0; $("connection").textContent = "Runner connected"; $("conn-dot").className = "dot on"; }
  catch { $("connection").textContent = "Runner unavailable"; $("conn-dot").className = "dot off"; }
}

/* ---------- run ---------- */
runBtn.addEventListener("click", async () => {
  clearError();
  if (!plan) await loadPlan();
  running = true; finishedRunId = null; resetTiles(); setSafety(SAFE_IDLE);
  runBtn.disabled = true; runBtn.textContent = "◌  Starting isolated previews…"; setAppSwitchDisabled(true);
  $("grid-subtitle").textContent = wsOpen ? "Live updates streaming" : "Live updates unavailable · results appear when the run finishes";
  try {
    const res = await fetch("/api/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...opts(), ...(flowId ? { flowId } : {}) }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.message || body.error || "Runner failed");
    const report = body.report || body;
    if (finishedRunId == null || report.runId !== finishedRunId) { // WS missed it: fall back to POST response
      if (report.plan) { setPlan({ ...report.plan, dimensions: plan?.dimensions ?? [] }); tiles = new Map(report.plan.slots.map((s) => [s.id, blank()])); }
      finishRun(report);
    }
  } catch (e) {
    running = false; runBtn.disabled = false; runBtn.textContent = runLabel(); setAppSwitchDisabled(false);
    showError((e.message || e) + " — is the runner up (docker compose / npm start -w @flagmatrix/runner)?");
    setProgress(); render();
  }
});

$("reset").addEventListener("click", () => { if (running) return; clearError(); setSafety(SAFE_IDLE); $("grid-subtitle").textContent = "Click a tile for the full screenshot and step list"; resetTiles(); });
$("strategy").addEventListener("change", () => { if (!running) loadPlan(); });
$("mobile").addEventListener("change", () => { if (!running) loadPlan(); });

fetch("/api/config").then((r) => r.json()).then(async (c) => {
  $("link-fs").href = c.flagsmithUrl;
  apps = c.apps?.length ? c.apps : [{ id: "crave", label: "Crave", publicUrl: c.craveUrl }];
  let saved = null; try { saved = localStorage.getItem("flagmatrix.app"); } catch { /* storage unavailable */ }
  currentApp = apps.some((a) => a.id === saved) ? saved : apps[0].id;
  renderAppSwitch();
  await loadPlan();
}).catch(() => loadPlan());
checkRunner(); setInterval(checkRunner, 10000); connectWs();
