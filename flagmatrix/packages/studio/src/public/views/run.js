// A run: grid of versions (live or finished), experiment impact, and the failure drawer.
import { h, clear, icon } from "../dom.js";
import { headline, formatDate, plural, KIND_TITLES } from "../format.js";
import { describeStep, humanize, impactText } from "../describe.js";
import { createTile, safetyBadge, highlight, flowLine } from "./parts.js";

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

  const breadcrumbs = h("nav.crumbs", { "aria-label": "Run navigation" },
    h("a", { href: `#/app/${enc}` }, detail.app.name),
    h("span", { "aria-hidden": "true" }, " / "),
    h("a", { href: `#/app/${enc}/history` }, "History"));
  const header = h("div");
  const impacts = h("div");
  const grid = h("div.run-grid");
  root.append(breadcrumbs, header, impacts, grid);
  const tiles = new Map();
  const compact = matchMedia("(max-width: 860px)");
  let builtFor = null;
  let builtWithReport = false;
  let headerFor, phase, progress, progressText;

  function sentenceFor(slot) {
    const l = live();
    const info = tileInfo[slot.id] ?? (l?.tiles ?? []).find((t) => t.slotId === slot.id);
    return info ?? { slotId: slot.id, sentence: slot.label };
  }

  function buildGrid(m) {
    const focusedSlot = grid.contains(document.activeElement) ? document.activeElement.dataset.slot : null;
    clear(grid); tiles.clear();
    builtFor = m.runId; builtWithReport = Boolean(m.report);
    const slots = [...m.plan.slots];
    if (m.report) slots.sort((a, b) => Number(isBad(m.slots[b.id]?.status)) - Number(isBad(m.slots[a.id]?.status)));
    const groups = [["On a desktop", slots.filter((s) => !s.viewport?.isMobile), ""], ["On a phone", slots.filter((s) => s.viewport?.isMobile), ".phone"]];
    for (const [title, list, cls] of groups) {
      if (!list.length) continue;
      const host = h(`div.tiles${cls}`);
      for (const slot of list) {
        const t = createTile(sentenceFor(slot), slot, openDrawer);
        tiles.set(slot.id, t); host.append(t.el);
      }
      grid.append(h("section", h("h2.group-title", `${title} (${list.length})`), host));
    }
    if (focusedSlot) tiles.get(focusedSlot)?.el.focus({ preventScroll: true });
  }

  function render() {
    const m = model();
    if (!m) return;
    const nextPhase = m.error ? "error" : m.report ? "finished" : m.plan ? "running" : "waiting";
    if (headerFor !== m.runId || phase !== nextPhase) {
      headerFor = m.runId;
      phase = nextPhase;
      renderHeader(m);
    }
    if (!m.plan) {
      clear(grid); tiles.clear();
      return;
    }
    if (builtFor !== m.runId || builtWithReport !== Boolean(m.report)) buildGrid(m);
    for (const slot of m.plan.slots) tiles.get(slot.id)?.update(m.slots[slot.id] ?? { status: "queued" });
    if (phase === "running") {
      const total = m.plan.slots.length;
      const finished = Object.values(m.slots).filter(({ status }) => status === "passed" || isBad(status)).length;
      if (progress.value !== finished) progress.value = finished;
      const text = `${finished} of ${plural(total, "version")} checked`;
      if (progressText.textContent !== text) progressText.textContent = text;
    }
  }

  function renderHeader(m) {
    const flow = detail.flows.find((f) => f.id === m.flowId);
    clear(header);
    clear(impacts);
    if (phase === "error") {
      header.append(h("div.result-head", h("h1", "The run stopped"), h("div.banner.error", { role: "alert" }, m.error)));
      return;
    }
    if (phase === "waiting") {
      header.append(h("h1", "Preparing the run"), h("div.loading", { role: "status" }, h("span.spinner"), "Getting the versions ready to test…"));
      return;
    }
    if (phase === "running") {
      progressText = h("p.run-progress-text", { role: "status" });
      progress = h("progress.progress", { max: m.plan.slots.length, value: 0, "aria-label": "Versions checked" });
      header.append(h("div.result-head",
        h("h1", "Testing your versions"), progressText, progress, flowLine(flow?.summary)));
      return;
    }
    const hd = headline(m.report.summary);
    const runAgain = h("button.btn.small", { type: "button", onclick: async () => {
      runAgain.disabled = true;
      try { await ctx.api(`/api/apps/${enc}/runs`, { method: "POST", body: { flowId: m.flowId } }); ctx.go(`#/app/${enc}/run/live`); }
      catch (error) { ctx.toast(error.message); runAgain.disabled = false; }
    } }, "Run again");
    header.append(h("div.result-head",
      h("div.run-heading", h(`h1.${hd.tone}`, hd.text), runAgain),
      h("p.muted.small", flow?.label, flow ? " · " : null, formatDate(m.report.startedAt)),
      flowLine(flow?.summary), safetyBadge(m.report)));
    const list = m.report.experimentImpacts ?? [];
    if (list.length) {
      const disclosure = h("details.disclosure.impact-disclosure", { open: !compact.matches },
        h("summary", "What this means for your experiments", h("span.impact-count", { "aria-label": plural(list.length, "experiment") }, list.length)),
        h("div.body", list.map((i) => h(`div.impact${i.severity === "degrades" ? ".degrades" : ""}`,
          h("h3", i.experimentName, h(`span.chip.${i.severity === "invalidates" ? "fail" : "run"}`, i.severity === "invalidates" ? "Result can't be trusted" : "Result may be skewed")),
          h("p", impactText(i, personaDescriptions)),
          h("p.small.muted", `${plural(i.affectedSlotIds.length, "version")} affected.`)))));
      impacts.append(disclosure);
      const syncDisclosure = () => { disclosure.open = !compact.matches; };
      compact.addEventListener("change", syncDisclosure);
      ctx.onLeave(() => compact.removeEventListener("change", syncDisclosure));
    }
  }

  // ---- drawer ---------------------------------------------------------------------------------
  function openDrawer(slotId) {
    const m = model();
    const slot = m.plan.slots.find((s) => s.id === slotId);
    const data = m.slots[slotId] ?? { status: "queued", steps: [] };
    const info = sentenceFor(slot);
    const f = data.failure;
    const vp = slot.viewport ?? { width: 1280, height: 800 };
    const failedStep = f && data.steps.find((s) => s.index === f.stepIndex);
    const shotUrl = failedStep?.screenshot ?? data.shot;
    const myImpacts = (m.report?.experimentImpacts ?? []).filter((i) => i.affectedSlotIds.includes(slotId));
    const rawSteps = detail.flows.find((flow) => flow.id === m.flowId)?.raw?.steps ?? [];
    const stepText = (s) => s.label?.trim() || (rawSteps[s.index] ? describeStep(rawSteps[s.index]) : humanize(s.action));
    const outlines = f && shotUrl ? highlight(f, vp) : [];
    const coveringElement = f?.kind === "obstructed" && f.interceptedBy;
    const statusText = { passed: "Passed", failed: "Failed", error: "Couldn't finish", running: "Testing", queued: "Waiting" }[data.status];

    const close = h("button.btn.small", { type: "button", autofocus: true, onclick: () => drawer.close(), "aria-label": "Close details" }, icon("close", 14), "Close");
    const drawer = h("dialog.drawer", { "aria-labelledby": "drawer-title" },
      h("div.drawer-head", h("div", h("div", { class: `chip ${data.status === "passed" ? "pass" : isBad(data.status) ? "fail" : "run"}` }, statusText),
        h("h2", { id: "drawer-title" }, info.sentence)), close),
      f ? h("div.callout", { role: "group", "aria-label": "What went wrong" },
        h("div.t", f.caption || KIND_TITLES[f.kind] || "This version failed"),
        failedStep ? h("div.muted.small", "Failed during ", stepText(failedStep)) : null) : null,
      shotUrl ? h("figure.drawer-evidence",
        h("div.big-shot", { class: vp.isMobile ? "phone" : "", style: { aspectRatio: `${vp.width} / ${vp.height}` } },
          h("img", { src: shotUrl, alt: f ? "Screenshot of the version when it failed" : "Latest screenshot of this version" }),
          outlines),
        outlines.length ? h("figcaption.evidence-label", h("span", { "aria-hidden": "true" }), coveringElement || "Element outlined in red") : null)
        : h("p.muted", data.status === "queued" || data.status === "running" ? "A screenshot will appear after the first step." : "No screenshot was captured."),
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
    const closeOnLeave = () => drawer.close();
    drawer.addEventListener("close", () => {
      drawer.remove();
      if (root.isConnected) tiles.get(slotId)?.el.focus({ preventScroll: true });
    }, { once: true });
    drawer.addEventListener("click", (event) => {
      if (event.target !== drawer) return;
      const bounds = drawer.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right) drawer.close();
    });
    document.body.append(drawer);
    drawer.showModal();
    ctx.onLeave(closeOnLeave);
  }

  render();
  if (isLive) ctx.subscribe(() => render());
  return root;
}
