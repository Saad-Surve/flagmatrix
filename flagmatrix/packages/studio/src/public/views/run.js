// A run: real persona × variant matrix (live or finished), quiet impact/safety lines, and right-side inspector.
import { h, append, clear, icon } from "../dom.js";
import { ago, formatDate, plural, safety, KIND_TITLES } from "../format.js";
import { describeStep, friendlyLabel, humanize, impactText } from "../describe.js";
import { highlight, flowLine, weightsOf } from "./parts.js";

const isBad = (s) => s === "failed" || s === "error";
const STATUS_TEXT = { queued: "Waiting", running: "Testing", passed: "Passed", failed: "Failed", error: "Couldn't finish" };
const toneOf = (s) => (s === "passed" ? "pass" : isBad(s) ? "fail" : s === "running" ? "run" : "queued");
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const lowerFirst = (t) => (t && t[1] && t[1] === t[1].toLowerCase() ? t[0].toLowerCase() + t.slice(1) : t);

function statusGlyph(status) {
  if (status === "running") return h("span.spinner");
  if (status === "passed") return icon("check", 13);
  if (isBad(status)) return icon("cross", 13);
  return h("span.dot");
}

function summarizeImpacts(list) {
  const byExp = new Map();
  for (const imp of list) {
    const g = byExp.get(imp.experimentName) ?? { name: imp.experimentName, severe: false, variants: [] };
    if (imp.severity === "invalidates") g.severe = true;
    const label = friendlyLabel(imp.variantLabel ?? imp.variant, imp.variant);
    const weight = imp.variantWeight != null ? ` (${imp.variantWeight}% of traffic)` : "";
    const text = `${label}${weight}`;
    if (!g.variants.includes(text)) g.variants.push(text);
    byExp.set(imp.experimentName, g);
  }
  const first = [...byExp.values()][0];
  const joined = first.variants.length > 1
    ? `${first.variants.slice(0, -1).join(", ")} and ${first.variants.at(-1)}`
    : first.variants[0];
  const extra = byExp.size > 1 ? ` (+${byExp.size - 1} more)` : "";
  return {
    severe: [...byExp.values()].some((x) => x.severe),
    line: `Experiment: ${first.name} — results ${first.severe ? "unreliable" : "may be skewed"} for ${joined}${extra}`,
  };
}

export async function runView(ctx, { id, runId }) {
  const enc = encodeURIComponent(id);
  const detail = await ctx.api(`/api/apps/${enc}`);
  const root = h("div");
  const live = () => (ctx.state.live && ctx.state.live.appId === id ? ctx.state.live : null);
  const isLive = runId === "live" || (live() && live().runId === runId);

  let report = null;
  const personaDescriptions = new Map((detail.matrixSummary?.personas ?? []).map((p) => [p.label, p.description]));
  let tileInfo = {};
  if (!isLive) {
    const res = await ctx.api(`/api/apps/${enc}/runs/${encodeURIComponent(runId)}`);
    report = res.report;
    tileInfo = Object.fromEntries(res.tiles.map((t) => [t.slotId, t]));
  } else if (!live()) {
    const latest = detail.app.latestRun;
    if (latest) { ctx.go(`#/app/${enc}/run/${encodeURIComponent(latest.runId)}`); return null; }
    return h("div.empty", h("h1", "No run in progress"), h("p", "Start a run from the app page."), h("div", h("a.btn", { href: `#/app/${enc}` }, "Back to the app")));
  }

  const lastShot = (steps) => [...(steps ?? [])].reverse().find((s) => s.screenshot)?.screenshot ?? null;
  function model() {
    const l = live();
    if (report) {
      return {
        runId: report.runId, plan: report.plan, flowId: report.flowId, report, error: null, startedAt: report.startedAt,
        slots: Object.fromEntries(report.results.map((r) => [r.slotId, { status: r.status, steps: r.steps, failure: r.failure ?? null, shot: r.finalScreenshot ?? lastShot(r.steps) }])),
      };
    }
    if (l?.report) {
      const r = l.report;
      return {
        runId: r.runId, plan: r.plan, flowId: r.flowId, report: r, error: null, startedAt: r.startedAt,
        slots: Object.fromEntries(r.results.map((x) => [x.slotId, { status: x.status, steps: x.steps, failure: x.failure ?? null, shot: x.finalScreenshot ?? lastShot(x.steps) }])),
      };
    }
    return l ? { runId: l.runId, plan: l.plan, flowId: l.flowId, report: null, error: l.error, startedAt: l.startedAt, slots: l.slots } : null;
  }

  const headerHost = h("div");
  const metaLinesHost = h("div.run-meta-lines");
  const matrixHost = h("div.matrix-section");
  root.append(headerHost, metaLinesHost, matrixHost);

  const cellUpdaters = new Map(); // slotId -> update(data)
  const cellButtons = new Map(); // slotId -> button element
  let builtFor = null;
  let builtWithReport = false;
  let headerFor = null;
  let phase = null;
  let progressEl = null;
  let countsEl = null;

  function sentenceFor(slot) {
    const l = live();
    const info = tileInfo[slot.id] ?? (l?.tiles ?? []).find((t) => t.slotId === slot.id);
    return info ?? { slotId: slot.id, sentence: slot.label, who: slot.label, what: "", flags: [] };
  }

  function renderHeader(m) {
    const flow = detail.flows.find((f) => f.id === m.flowId);
    clear(headerHost);
    clear(metaLinesHost);

    if (phase === "error") {
      headerHost.append(h("div.run-header",
        h("h1", "Run stopped"),
        h("div.notice.error", { role: "alert" }, icon("cross", 15), h("div.notice-title", "The run could not finish"), h("div.notice-body", m.error))));
      return;
    }
    if (phase === "waiting") {
      headerHost.append(h("div.run-header",
        h("h1", "Preparing run"),
        h("div.meta-line-row", h("span.spinner"), h("span", "Planning versions and starting test browsers…"))));
      return;
    }

    const flowTitle = flow?.label ?? "Run";
    const runAgain = h("button.btn.sm", { type: "button", onclick: async () => {
      runAgain.disabled = true;
      try { await ctx.api(`/api/apps/${enc}/runs`, { method: "POST", body: { flowId: m.flowId } }); ctx.go(`#/app/${enc}/run/live`); }
      catch (error) { ctx.toast(error.message); runAgain.disabled = false; }
    } }, "Run again");

    if (phase === "running") {
      countsEl = h("div.run-counts", { role: "status" });
      progressEl = h("progress.progress", { max: m.plan.slots.length, value: 0, "aria-label": "Versions checked" });
      headerHost.append(h("div.run-header",
        h("div.run-title-row",
          h("div.run-title-group", h("h1", flowTitle), countsEl),
          h("div.actions", h("a.btn.sm", { href: `#/app/${enc}/history` }, "History"))),
        progressEl,
        flowLine(flow?.summary)));
      return;
    }

    const total = m.report.summary.passed + m.report.summary.failed + m.report.summary.errored;
    const passed = m.report.summary.passed;
    const failed = m.report.summary.failed + m.report.summary.errored;

    headerHost.append(h("div.run-header",
      h("div.run-title-row",
        h("div.run-title-group",
          h("h1", flowTitle),
          h("div.run-counts",
            h("span.tabular", plural(total, "version")),
            h("span.count-sep", "·"),
            h("span.tabular.count-pass", `${passed} passed`),
            h("span.count-sep", "·"),
            h(`span.tabular${failed ? ".count-fail" : ""}`, `${failed} failed`),
            m.report.startedAt ? [h("span.count-sep", "·"), h("time.muted", { datetime: m.report.startedAt, title: formatDate(m.report.startedAt) }, ago(m.report.startedAt))] : null)),
        h("div.actions",
          h("a.btn.sm", { href: `#/app/${enc}/history` }, "History"),
          runAgain)),
      flowLine(flow?.summary)));

    // Quiet 1-line Experiment impact + Data safety lines under the run header (details on click)
    const impacts = m.report.experimentImpacts ?? [];
    if (impacts.length) {
      const sum = summarizeImpacts(impacts);
      let open = false;
      const detailBox = h("div");
      const btn = h("button.btn.link-btn", { type: "button", "aria-expanded": "false", onclick: () => {
        open = !open;
        btn.setAttribute("aria-expanded", String(open));
        btn.textContent = open ? "Hide details" : "Details";
        clear(detailBox);
        if (open) {
          detailBox.append(h("div.meta-line-detail", impacts.map((i) => h("div",
            h("strong", i.experimentName), " — ", impactText(i, personaDescriptions),
            h("div.xs.muted", `${plural(i.affectedSlotIds.length, "version")} affected.`)))));
        }
      } }, "Details");
      metaLinesHost.append(h("div.meta-line",
        h(`div.meta-line-row.${sum.severe ? "bad" : "warn"}`,
          icon(sum.severe ? "alert" : "flask", 14),
          h("div.meta-line-text", h("span", sum.line), btn)),
        detailBox));
    }

    const s = safety(m.report);
    let safetyOpen = false;
    const safetyDetail = h("div");
    const safetyBtn = h("button.btn.link-btn", { type: "button", "aria-expanded": "false", onclick: () => {
      safetyOpen = !safetyOpen;
      safetyBtn.setAttribute("aria-expanded", String(safetyOpen));
      safetyBtn.textContent = safetyOpen ? "Hide details" : "Details";
      clear(safetyDetail);
      if (safetyOpen) safetyDetail.append(h("div.meta-line-detail", h("strong", s.title), h("div", s.sub)));
    } }, "Details");
    metaLinesHost.append(h("div.meta-line",
      h(`div.meta-line-row.${s.tone}`,
        icon(s.tone === "ok" ? "shield" : "alert", 14),
        h("div.meta-line-text", h("span", s.line), safetyBtn)),
      safetyDetail));
  }

  function createMatrixCell(slot, otherFlags, { rowIdx, colIdx, compact = false } = {}) {
    const vp = slot.viewport ?? { width: 1280, height: 800 };
    const info = sentenceFor(slot);
    const shot = h(`div.shot${vp.isMobile ? ".is-phone" : ""}`, { style: { aspectRatio: `${vp.width} / ${vp.height}` } });
    const stateEl = h("div.m-cell-state");
    const whyEl = h("div.m-cell-why");
    const secondaryText = otherFlags.length
      ? otherFlags.map((d) => {
        const val = d.values.find((v) => v.id === slot.picks?.[d.id]);
        if (!val) return "";
        const key = d.feature || d.id;
        return `${key}: ${lowerFirst(friendlyLabel(val.label, val.value ?? val.id))}`;
      }).filter(Boolean).join(" · ")
      : "";

    const vpLabel = vp.isMobile ? `Phone ${vp.width}×${vp.height}` : `${vp.label ?? "Viewport"} ${vp.width}×${vp.height}`;
    const foot = compact
      ? h("div.m-cell-foot",
        stateEl,
        h("span.m-cell-dim", vpLabel),
        info.who ? h("span.m-cell-extra-who", info.who) : null,
        secondaryText ? h("span.m-cell-dim", { title: secondaryText }, secondaryText) : null)
      : h("div.m-cell-foot",
        stateEl,
        secondaryText ? h("span.m-cell-dim", { title: secondaryText }, secondaryText) : null);

    const el = h("button", {
      type: "button",
      class: compact ? "m-cell m-cell-extra" : "m-cell",
      "data-slot": slot.id,
      ...(rowIdx !== undefined ? { "data-row": rowIdx, "data-col": colIdx } : {}),
      onclick: () => openDrawer(slot.id),
    }, shot, foot, whyEl);

    let lastSrc, lastStatus, lastFailure;
    function update(data) {
      const status = data.status ?? "queued";
      if (status === lastStatus && data.shot === lastSrc && data.failure === lastFailure) return;
      lastStatus = status;
      lastFailure = data.failure;
      const fail = isBad(status);
      el.className = `${compact ? "m-cell m-cell-extra" : "m-cell"}${fail ? " is-fail" : ""}`;
      el.setAttribute("aria-label", `${info.sentence}. ${STATUS_TEXT[status] ?? status}${data.failure ? `. ${data.failure.caption}` : ""}. Inspect details`);
      clear(stateEl);
      stateEl.className = `m-cell-state ${toneOf(status)}`;
      stateEl.append(statusGlyph(status), STATUS_TEXT[status] ?? status);
      whyEl.textContent = data.failure?.caption ?? "";
      whyEl.title = data.failure?.caption ?? "";
      if (!data.shot || data.shot !== lastSrc) {
        clear(shot).append(data.shot
          ? h("img", { src: data.shot, alt: "", loading: "lazy" })
          : h("div.ph", status === "queued" ? "Waiting" : status === "running" ? "Testing…" : "No screenshot"));
        lastSrc = data.shot;
      }
      shot.querySelector(".hl")?.remove();
      if (status === "failed" && data.shot) shot.append(...highlight(data.failure, vp));
    }

    update({ status: "queued" });
    cellUpdaters.set(slot.id, update);
    cellButtons.set(slot.id, el);
    return el;
  }

  function handleMatrixKeys(e) {
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if (!keys.includes(e.key)) return;
    const btn = e.target.closest?.("button.m-cell[data-row]");
    if (!btn) return;
    const r = Number(btn.dataset.row);
    const c = Number(btn.dataset.col);
    const cells = [...matrixHost.querySelectorAll("button.m-cell[data-row]")];
    const dr = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const dc = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    let nr = r + dr, nc = c + dc;
    const maxR = Math.max(...cells.map((x) => Number(x.dataset.row)));
    const maxC = Math.max(...cells.map((x) => Number(x.dataset.col)));
    while (nr >= 0 && nr <= maxR && nc >= 0 && nc <= maxC) {
      const target = cells.find((x) => Number(x.dataset.row) === nr && Number(x.dataset.col) === nc);
      if (target) { e.preventDefault(); target.focus(); return; }
      nr += dr; nc += dc;
    }
  }

  function buildMatrix(m) {
    const focusedSlot = matrixHost.contains(document.activeElement) ? document.activeElement.dataset.slot : null;
    clear(matrixHost);
    cellUpdaters.clear();
    cellButtons.clear();
    builtFor = m.runId;
    builtWithReport = Boolean(m.report);

    const dims = detail.matrix?.dimensions ?? [];
    const personaDim = dims.find((d) => d.kind === "persona");
    const flagDims = dims.filter((d) => d.kind === "flag");
    const primaryFlag = flagDims.find((d) => d.experiment) ?? flagDims[0];
    const otherFlags = flagDims.filter((d) => d !== primaryFlag);

    const catalogSegs = new Map((detail.catalog?.segments ?? []).map((s) => [s.name, s]));
    const weights = primaryFlag ? weightsOf(detail, primaryFlag.feature, primaryFlag.values) : new Map();

    const mainSlots = m.plan.slots.filter((s) => !s.extra && !s.viewport?.isMobile);
    const extraSlots = m.plan.slots.filter((s) => s.extra || s.viewport?.isMobile);

    const rows = personaDim ? personaDim.values : [{ id: "_all", label: "Everyone", description: "All visitors", segments: [] }];
    const cols = primaryFlag ? primaryFlag.values : [{ id: "_default", label: "Default", value: null, control: true }];

    const table = h("table.matrix-table", { role: "grid", onkeydown: handleMatrixKeys },
      h("thead", h("tr",
        h("th.col-rowhead", { scope: "col" }, "Customer type"),
        cols.map((col) => {
          const weight = weights.get(String(col.value ?? col.id));
          const colTitle = friendlyLabel(col.label, col.value ?? col.id);
          const sub = [weight !== undefined ? `${weight}% traffic` : null, col.control ? "default" : null].filter(Boolean).join(" · ");
          return h("th", { scope: "col" },
            h("div.col-head-title", h("span", colTitle)),
            sub ? h("div.col-head-sub.tabular", sub) : null);
        }))),
      h("tbody", rows.map((row, rIdx) => {
        const segRule = (row.segments ?? []).map((n) => catalogSegs.get(n)?.plainEnglish).filter(Boolean).map(cap).join("; ");
        return h("tr",
          h("th", { scope: "row" },
            h("div.row-head-title", row.description || row.label),
            segRule ? h("div.row-head-sub", segRule) : (row.segments?.length ? h("div.row-head-sub", row.segments.join(", ")) : null)),
          cols.map((col, cIdx) => {
            const matching = mainSlots.filter((s) =>
              (!personaDim || s.picks?.[personaDim.id] === row.id) && (!primaryFlag || s.picks?.[primaryFlag.id] === col.id));
            if (!matching.length) {
              const reason = m.plan.strategy === "pairwise" ? "not needed — covered by pairwise" : "not tested";
              return h("td", h("div.m-cell-empty", { title: reason, "aria-label": reason }, "—"));
            }
            return h("td", { class: matching.length > 1 ? "cell-stack" : null },
              matching.map((slot) => createMatrixCell(slot, otherFlags, { rowIdx: rIdx, colIdx: cIdx })));
          }));
      })));

    const blockHead = primaryFlag
      ? h("div.matrix-block-head",
        h("h2", `${humanize(primaryFlag.label || primaryFlag.feature)} matrix `, h("code.muted", primaryFlag.feature)),
        h("span.xs.muted", m.plan.strategy === "pairwise" ? "Pairwise coverage" : "Exhaustive coverage"))
      : null;

    matrixHost.append(h("div.matrix-block", blockHead, h("div.matrix-wrap", table)));

    if (extraSlots.length) {
      matrixHost.append(h("div.matrix-block",
        h("div.matrix-block-head", h("h2", "Also tested"), h("span.xs.muted", `${plural(extraSlots.length, "additional viewport")}`)),
        h("div.also-row", extraSlots.map((slot) => createMatrixCell(slot, flagDims, { compact: true })))));
    }

    if (focusedSlot) cellButtons.get(focusedSlot)?.focus({ preventScroll: true });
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
      clear(matrixHost);
      cellUpdaters.clear();
      return;
    }
    if (builtFor !== m.runId || builtWithReport !== Boolean(m.report)) buildMatrix(m);
    for (const slot of m.plan.slots) cellUpdaters.get(slot.id)?.(m.slots[slot.id] ?? { status: "queued" });
    if (phase === "running") {
      const total = m.plan.slots.length;
      const vals = Object.values(m.slots);
      const passed = vals.filter((x) => x.status === "passed").length;
      const failed = vals.filter((x) => isBad(x.status)).length;
      const finished = passed + failed;
      if (progressEl && progressEl.value !== finished) progressEl.value = finished;
      if (countsEl) {
        clear(countsEl);
        append(countsEl, [
          h("span.spinner"),
          h("span.tabular", `${finished} of ${plural(total, "version")} checked`),
          h("span.count-sep", "·"),
          h("span.tabular.count-pass", `${passed} passed`),
          failed ? [h("span.count-sep", "·"), h("span.tabular.count-fail", `${failed} failed`)] : null,
        ]);
      }
    }
  }

  // ---- right-side inspector drawer ------------------------------------------------------------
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
    const statusText = STATUS_TEXT[data.status] ?? data.status;

    const dims = detail.matrix?.dimensions ?? [];
    const primaryFlag = dims.filter((d) => d.kind === "flag").find((d) => d.experiment) ?? dims.find((d) => d.kind === "flag");
    const primaryVariant = primaryFlag?.values.find((v) => v.id === slot.picks?.[primaryFlag.id]);
    const inspectorTitle = primaryVariant && info.who
      ? `${info.who} × ${friendlyLabel(primaryVariant.label, primaryVariant.value ?? primaryVariant.id)}`
      : info.sentence;
    const extraContext = [
      info.flags?.filter((x) => x.feature !== primaryFlag?.feature).map((x) => `${x.flag}: ${x.variant}`).join(" · "),
      `${vp.isMobile ? "Phone" : (vp.label ?? "Viewport")} ${vp.width}×${vp.height}`,
    ].filter(Boolean).join(" · ");

    const close = h("button.btn.sm", { type: "button", autofocus: true, onclick: () => drawer.close(), "aria-label": "Close inspector" }, icon("close", 14), "Close");
    const drawer = h("dialog.drawer", { "aria-labelledby": "drawer-title" },
      h("div.drawer-head",
        h("div.drawer-head-titles",
          h(`div.drawer-status.${toneOf(data.status)}`, statusGlyph(data.status), statusText),
          h("h2", { id: "drawer-title" }, inspectorTitle),
          extraContext ? h("p.xs.muted", extraContext) : null),
        close),
      f ? h("div.callout", { role: "group", "aria-label": "What went wrong" },
        icon("alert", 15),
        h("div.t", f.caption || KIND_TITLES[f.kind] || "This version failed"),
        failedStep ? h("div.sub", `Failed at step ${failedStep.index + 1}: ${stepText(failedStep)}`) : null) : null,
      shotUrl ? h("figure.drawer-evidence",
        h("div.big-shot", { class: vp.isMobile ? "phone" : "", style: { aspectRatio: `${vp.width} / ${vp.height}` } },
          h("img", { src: shotUrl, alt: f ? "Screenshot when this version failed" : "Latest screenshot of this version" }),
          outlines),
        outlines.length ? h("figcaption.evidence-label", h("span", { "aria-hidden": "true" }), coveringElement ? `Covering element outlined: ${coveringElement}` : "Covering element outlined") : null)
        : h("p.muted.small", data.status === "queued" || data.status === "running" ? "A screenshot will appear after the first step." : "No screenshot was captured."),
      myImpacts.length ? h("div.meta-line-detail", myImpacts.map((i) => h("div",
        h("strong", `Effect on ${i.experimentName}: `), impactText(i, personaDescriptions)))) : null,
      h("section", { style: { display: "grid", gap: "8px" } },
        h("h3", "Step timeline"),
        data.steps.length ? h("ol.step-list", [...data.steps].sort((a, b) => a.index - b.index).map((s) =>
          h(`li.${s.status}`,
            h("span.mark", { "aria-hidden": "true" }, s.status === "passed" ? icon("check", 13) : s.status === "failed" ? icon("cross", 13) : "—"),
            h("span", `${s.index + 1}. ${stepText(s)}`),
            s.durationMs != null ? h("span.dur.tabular", `${s.durationMs} ms`) : h("span"),
            s.screenshot ? h("a.thumb", { href: s.screenshot, target: "_blank", rel: "noreferrer" }, "Screenshot") : h("span"))))
          : h("p.muted.small", "No steps yet.")),
      h("details.disclosure",
        h("summary", "Technical details"),
        h("div.body",
          h("div.kv",
            h("span.muted", "Version id"), h("code", slotId),
            h("span.muted", "Screen"), h("code", `${slot.viewport?.width} × ${slot.viewport?.height}`),
            f?.selector ? [h("span.muted", "Selector"), h("code", f.selector)] : null,
            f?.interceptedBy ? [h("span.muted", "Intercepted by"), h("code", f.interceptedBy)] : null,
            f?.detail ? [h("span.muted", "Raw error"), h("code", f.detail)] : null),
          h("div.xs.muted", "Test visitor traits"),
          h("pre.code", { tabindex: "0" }, JSON.stringify(slot.traits, null, 2)),
          h("div.xs.muted", "Flags forced"),
          h("pre.code", { tabindex: "0" }, JSON.stringify(slot.flagOverrides, null, 2)),
          m.report?.results.find((r) => r.slotId === slotId)?.quarantine ? [
            h("div.xs.muted", "What the shim saw"),
            h("pre.code", { tabindex: "0" }, JSON.stringify(m.report.results.find((r) => r.slotId === slotId).quarantine, null, 2)),
          ] : null)));

    const closeOnLeave = () => drawer.close();
    drawer.addEventListener("close", () => {
      drawer.remove();
      if (root.isConnected) cellButtons.get(slotId)?.focus({ preventScroll: true });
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
