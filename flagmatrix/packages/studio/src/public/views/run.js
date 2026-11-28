// A run: grid of versions (live or finished), experiment impact, and the failure drawer.
import { h, clear, icon } from "../dom.js";
import { headline, formatDate, plural, KIND_TITLES } from "../format.js";
import { describeStep, humanize, impactText } from "../describe.js";
import { createTile, safetyBadge, highlight } from "./parts.js";

const isBad = (s) => s === "failed" || s === "error";

export async function runView(ctx, { id, runId }) {
  const enc = encodeURIComponent(id);
  const detail = await ctx.api(`/api/apps/${enc}`);
  const root = h("div");
  const live = () => ctx.state.live && ctx.state.live.appId === id ? ctx.state.live : null;
  const isLive = runId === "live" || (live() && live().runId === runId);

  let report = null;
  const personaDescriptions = new Map((detail.matrixSummary?.personas ?? []).map((p) => [p.label, p.description]));
  let tileInfo = {}; // slotId -> sentence info
  if (!isLive) {
    const res = await ctx.api(`/api/apps/${enc}/runs/${encodeURIComponent(runId)}`);
    report = res.report; tileInfo = Object.fromEntries(res.tiles.map((t) => [t.slotId, t]));
  } else if (!live()) {
    const latest = detail.app.latestRun;
    if (latest) { ctx.go(`#/app/${enc}/run/${encodeURIComponent(latest.runId)}`); return null; }
    return h("div.empty", h("h1", "No run in progress"), h("p", "Start a run from the app page."), h("a.btn", { href: `#/app/${enc}` }, "Back to the app"));
  }

  // The shape the view renders from, whether live or a saved report.
  function model() {
    const l = live();
    if (report) {
      return { runId: report.runId, plan: report.plan, flowId: report.flowId, report, error: null, startedAt: report.startedAt,
        slots: Object.fromEntries(report.results.map((r) => [r.slotId, { status: r.status, steps: r.steps, failure: r.failure ?? null, shot: r.finalScreenshot ?? lastShot(r.steps) }])) };
    }
    if (l?.report) {
      const r = l.report;
      return { runId: r.runId, plan: r.plan, flowId: r.flowId, report: r, error: null, startedAt: r.startedAt,
        slots: Object.fromEntries(r.results.map((x) => [x.slotId, { status: x.status, steps: x.steps, failure: x.failure ?? null, shot: x.finalScreenshot ?? lastShot(x.steps) }])) };
    }
    return l ? { runId: l.runId, plan: l.plan, flowId: l.flowId, report: null, error: l.error, startedAt: l.startedAt, slots: l.slots } : null;
  }
  const lastShot = (steps) => [...(steps ?? [])].reverse().find((s) => s.screenshot)?.screenshot ?? null;

  const header = h("div");
  const impacts = h("div");
  const grid = h("div", { style: { display: "grid", gap: "32px", marginTop: "32px" } });
  root.append(header, impacts, grid);
  const tiles = new Map();
  let builtFor = null;
  let builtWithReport = false;

  function sentenceFor(slot) {
    const l = live();
    const info = tileInfo[slot.id] ?? (l?.tiles ?? []).find((t) => t.slotId === slot.id);
    return info ?? { slotId: slot.id, sentence: slot.label };
  }

  function buildGrid(m) {
    clear(grid); tiles.clear();
    builtFor = m.runId; builtWithReport = Boolean(m.report);
    const slots = [...m.plan.slots];
    if (m.report) slots.sort((a, b) => Number(isBad(m.slots[b.id]?.status)) - Number(isBad(m.slots[a.id]?.status)));
    const groups = [["On a desktop", slots.filter((s) => !s.viewport?.isMobile), ""], ["On a phone", slots.filter((s) => s.viewport?.isMobile), ".phone"]];
    for (const [title, list, cls] of groups) {
      if (!list.length) continue;
      const host = h(`div.tiles${cls}`);
      for (const slot of list) {
        const t = createTile(sentenceFor(slot), slot, (slotId) => openDrawer(slotId, t.el));
        tiles.set(slot.id, t); host.append(t.el);
      }
      grid.append(h("section", h("div.group-title", `${title} (${list.length})`), host));
    }
  }

  function render() {
    const m = model();
    if (!m) return;
    if (!m.plan) {
      clear(header).append(h("div.loading", { role: "status" }, h("span.spinner"), "Waiting for the run to start"));
      return;
    }
    if (builtFor !== m.runId || builtWithReport !== Boolean(m.report)) buildGrid(m);
    for (const slot of m.plan.slots) tiles.get(slot.id)?.update(m.slots[slot.id] ?? { status: "queued" });
    renderHeader(m);
  }

  function renderHeader(m) {
    const total = m.plan.slots.length;
    const statuses = m.plan.slots.map((s) => m.slots[s.id]?.status ?? "queued");
    const finished = statuses.filter((s) => s === "passed" || isBad(s)).length;
    const flow = detail.flows.find((f) => f.id === m.flowId);
    const flowLine = flow ? h("p.flow-line", flow.summary.split(" → ").flatMap((p, i) => (i ? [h("span.arrow", "→"), p] : [p]))) : null;
    clear(header);
    clear(impacts);
    if (m.error) {
      header.append(h("div.crumbs", h("a", { href: `#/app/${enc}` }, detail.app.name)), h("h1", "The run stopped"), h("div.banner.error", { role: "alert", style: { marginTop: "16px" } }, m.error));
      return;
    }
    if (!m.report) {
      header.append(h("div.crumbs", h("a", { href: `#/app/${enc}` }, detail.app.name)),
        h("div.result-head",
          h("h1", "Trying every version"),
          h("div.headline.run", h("span", { "aria-live": "polite" }, `Checked ${finished} of ${plural(total, "version")}`)),
          h("div.progress", { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": finished, "aria-label": "Versions checked" }, h("i", { style: { width: `${(finished / total) * 100}%` } })),
          flowLine));
      return;
    }
    const hd = headline(m.report.summary);
    header.append(h("div.crumbs", h("a", { href: `#/app/${enc}` }, detail.app.name), " / ", h("a", { href: `#/app/${enc}/history` }, "History")),
      h("div.result-head",
        h("h1", { "aria-live": "polite" }, h(`span`, { style: { color: `var(--${hd.tone === "fail" ? "fail" : "pass"})` } }, hd.text)),
        h("p.muted", `${formatDate(m.report.startedAt)}. Tested: `, flow ? flow.label : m.flowId),
        flowLine, safetyBadge(m.report),
        h("div", h("button.btn.small", { type: "button", onclick: async (e) => {
          e.target.disabled = true;
          try { await ctx.api(`/api/apps/${enc}/runs`, { method: "POST", body: { flowId: m.flowId } }); ctx.go(`#/app/${enc}/run/live`); }
          catch (error) { ctx.toast(error.message); e.target.disabled = false; }
        } }, "Run again"))));
    const list = (m.report.experimentImpacts ?? []).map((i) => ({ ...i, text: impactText(i, personaDescriptions) }));
    if (list.length) {
      impacts.append(h("div", { style: { display: "grid", gap: "12px", marginTop: "28px" } }, h("h2", "What this means for your experiments"),
        ...list.map((i) => h(`div.impact${i.severity === "degrades" ? ".degrades" : ""}`,
          h("h3", i.experimentName, h(`span.chip.${i.severity === "invalidates" ? "fail" : "run"}`, i.severity === "invalidates" ? "Result can't be trusted" : "Result may be skewed")),
          h("p", i.text ?? i.message),
          h("p.small.muted", `${plural(i.affectedSlotIds.length, "version")} affected${i.metricNames.length ? `. Measured by ${i.metricNames.join(", ")}` : ""}.`)))));
    }
  }

  // ---- drawer ---------------------------------------------------------------------------------
  function openDrawer(slotId, opener) {
    const m = model();
    const slot = m.plan.slots.find((s) => s.id === slotId);
    const data = m.slots[slotId] ?? { status: "queued", steps: [] };
    const info = sentenceFor(slot);
    const f = data.failure;
    const vp = slot.viewport ?? { width: 1280, height: 800 };
    const failShot = f && data.steps.find((s) => s.index === f.stepIndex)?.screenshot;
    const shotUrl = failShot ?? data.shot;
    const myImpacts = (m.report?.experimentImpacts ?? []).filter((i) => i.affectedSlotIds.includes(slotId));
    const failedStep = f && data.steps.find((s) => s.index === f.stepIndex);
    const rawSteps = detail.flows.find((f) => f.id === m.flowId)?.raw?.steps ?? [];
    const stepText = (s) => s.label ?? (rawSteps[s.index] ? describeStep(rawSteps[s.index]) : humanize(s.action));
    const statusText = { passed: "Passed", failed: "Failed", error: "Error", running: "Running", queued: "Waiting" }[data.status];

    const close = h("button.btn.small", { type: "button", onclick: closeDrawer, "aria-label": "Close details" }, icon("close", 14), "Close");
    const drawer = h("div.drawer", { role: "dialog", "aria-modal": "true", "aria-labelledby": "drawer-title", tabindex: "-1" },
      h("div.drawer-head", h("div", h("div", { class: `chip ${data.status === "passed" ? "pass" : isBad(data.status) ? "fail" : "run"}` }, statusText),
        h("h2", { id: "drawer-title", style: { fontSize: "20px", marginTop: "8px", lineHeight: 1.3 } }, info.sentence)), close),
      f ? h("div.callout", { role: "group", "aria-label": "What went wrong" },
        h("div.t", KIND_TITLES[f.kind] ?? "This version failed"), h("div", f.caption),
        h("div.muted.small", [failedStep?.label ? `Failed at "${failedStep.label}"` : f.stepIndex !== undefined ? `Failed at step ${f.stepIndex + 1}` : "", f.interceptedBy && !f.caption.includes(f.interceptedBy) ? `. Covered by ${f.interceptedBy}.` : ""].join(""))) : null,
      shotUrl ? h("div.big-shot", { class: vp.isMobile ? "phone" : "", style: { aspectRatio: `${vp.width} / ${vp.height}` } },
        h("img", { src: shotUrl, alt: f ? `Screenshot at the failing step. ${f.interceptedBy ? `${f.interceptedBy} is highlighted.` : ""}` : "Final screenshot of this version" }),
        ...(f ? highlight(f, vp, true) : [])) : h("p.muted", "No screenshot yet."),
      f && !f.box && shotUrl ? h("p.muted.small", `Open the screenshot to see ${f.interceptedBy ? `where ${f.interceptedBy} sits` : "the page"} at the moment it failed.`) : null,
      ...myImpacts.map((i) => h(`div.impact${i.severity === "degrades" ? ".degrades" : ""}`, h("h3", `Effect on "${i.experimentName}"`), h("p", impactText(i, personaDescriptions)))),
      h("section", h("h3", { style: { marginBottom: "6px" } }, "What was tested"),
        data.steps.length ? h("ol.step-list", [...data.steps].sort((a, b) => a.index - b.index).map((s) => h(`li.${s.status}`, h("span.mark", { "aria-hidden": "true" }, s.status === "passed" ? "✓" : s.status === "failed" ? "✕" : ""),
          h("span", stepText(s)), s.screenshot ? h("a.thumb", { href: s.screenshot, target: "_blank", rel: "noreferrer" }, "Screenshot") : h("span")))) : h("p.muted", "No steps yet.")),
      h("details.disclosure", h("summary", "Technical details"), h("div.body",
        h("div.kv", h("span.muted", "Version id"), h("code", slotId), h("span.muted", "Screen"), `${slot.viewport?.width} × ${slot.viewport?.height}`,
          f?.selector ? [h("span.muted", "Element"), h("code", f.selector)] : null, f?.detail ? [h("span.muted", "Detail"), h("code", f.detail)] : null),
        h("div.muted.small", "Test visitor traits"), h("pre.code", { tabindex: "0" }, JSON.stringify(slot.traits, null, 2)),
        h("div.muted.small", "Flags forced"), h("pre.code", { tabindex: "0" }, JSON.stringify(slot.flagOverrides, null, 2)),
        m.report?.results.find((r) => r.slotId === slotId)?.quarantine ? [h("div.muted.small", "What the shim saw"), h("pre.code", { tabindex: "0" }, JSON.stringify(m.report.results.find((r) => r.slotId === slotId).quarantine, null, 2))] : null)));
    const scrim = h("div.scrim", { onclick: closeDrawer });
    const onKey = (e) => {
      if (e.key === "Escape") return closeDrawer();
      if (e.key !== "Tab") return;
      const f = [...drawer.querySelectorAll("a[href], button, summary, pre[tabindex]")].filter((x) => !x.disabled);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    function closeDrawer() { scrim.remove(); drawer.remove(); document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; opener?.focus(); }
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    document.body.append(scrim, drawer);
    ctx.onLeave(() => { scrim.remove(); drawer.remove(); document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; });
    drawer.focus();
  }

  render();
  if (isLive) ctx.subscribe(() => render());
  return root;
}
