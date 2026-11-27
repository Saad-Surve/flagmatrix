// Shared building blocks: stepper, safety badge, tiles with failure highlight, catalog sections.
import { h, icon, clear } from "../dom.js";
import { plural, safety } from "../format.js";

export const SETUP_STEPS = ["Connect Flagsmith", "Pick environment", "App address", "Flow", "Review"];
export function stepper(current) {
  return h("ol.stepper", { "aria-label": "Setup progress" }, SETUP_STEPS.map((label, i) =>
    h("li", { class: i < current ? "done" : "", "aria-current": i === current ? "step" : null }, label)));
}

export function safetyBadge(report) {
  const s = safety(report);
  return h(`div.safety.${s.tone}`, { role: "status" }, icon(s.tone === "ok" ? "shield" : "alert", 18), h("div.t", s.title), h("div.s", s.sub));
}

/** Absolutely positioned outline for the element that covers the target (needs failure.box + viewport). */
export function highlight(failure, viewport, withLabel) {
  const b = failure?.box;
  if (!b || !viewport || ![b.x, b.y, b.width, b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0) return [];
  const pct = (v, total) => `${Math.min(100, Math.max(0, (v / total) * 100))}%`;
  const style = { left: pct(b.x, viewport.width), top: pct(b.y, viewport.height), width: pct(b.width, viewport.width), height: pct(b.height, viewport.height) };
  const out = [h("div.hl", { style, "data-testid": "failure-box" })];
  const name = failure.interceptedBy;
  if (withLabel && name) out.push(h("div.hl-label", { style: { left: style.left, top: style.top } }, name));
  return out;
}

const STATUS_TEXT = { queued: "Waiting", running: "Running", passed: "Passed", failed: "Failed", error: "Error" };
const tone = (s) => (s === "passed" ? "pass" : s === "failed" || s === "error" ? "fail" : s === "running" ? "run" : "queued");

/**
 * A version tile: screenshot at its true aspect ratio, status line, one sentence.
 * Returns { el, update(slotData) } so live runs can change it in place.
 */
export function createTile(tileInfo, slot, onOpen) {
  const vp = slot.viewport ?? { width: 1280, height: 800 };
  const shot = h("div.shot", { style: { aspectRatio: `${vp.width} / ${vp.height}` } });
  const state = h("div.state");
  const why = h("div.why");
  const el = h("button.tile", { type: "button", onclick: () => onOpen?.(slot.id), "data-slot": slot.id }, shot, state, h("div.sentence", tileInfo.sentence), why);
  let lastSrc = null;
  function update(data) {
    const status = data.status ?? "queued";
    el.className = `tile ${tone(status) === "fail" ? "fail" : ""}`;
    el.setAttribute("aria-label", `${tileInfo.sentence}. ${STATUS_TEXT[status] ?? status}${data.failure ? `. ${data.failure.caption}` : ""}. Open details`);
    clear(state);
    state.className = `state ${tone(status)}`;
    state.append(status === "running" ? h("span.spinner") : status === "passed" ? icon("check") : status === "failed" || status === "error" ? icon("cross") : h("span.dot"), STATUS_TEXT[status] ?? status);
    why.textContent = data.failure?.caption ?? "";
    if (data.shot && data.shot !== lastSrc) {
      lastSrc = data.shot;
      clear(shot);
      shot.append(h("img", { src: data.shot, alt: "", loading: "lazy" }));
    } else if (!data.shot && !lastSrc) {
      clear(shot);
      shot.append(h("div.ph", status === "queued" ? "Waiting to start" : status === "running" ? "Starting" : "No screenshot"));
    }
    for (const n of shot.querySelectorAll(".hl, .hl-label")) n.remove();
    if (status === "failed") shot.append(...highlight(data.failure, vp, false));
  }
  update({ status: "queued" });
  return { el, update };
}

// ---- catalog: flags, segments, experiments in plain English ------------------------------------

const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

export function flagsSection(detail) {
  const flags = detail.matrixSummary?.flags ?? [];
  if (!flags.length) return null;
  const catalog = detail.catalog;
  return h("section.section", h("h2", "Flags and variants"),
    h("p.lede", "FlagMatrix switches each of these to every variant in turn, so you see what visitors would see. Dashed outline marks the normal setting."),
    h("div.lines", flags.map((f) => {
      const feat = catalog?.features?.find((x) => x.name === f.feature);
      return h("div.flag-row",
        h("div", h("div.flag-name", f.label || f.feature, f.experiment ? h("span.chip.exp", "In experiment") : null),
          f.description ? h("div.muted.small", f.description) : null,
          f.label !== f.feature ? h("div.muted.small.mono", f.feature) : null),
        h("div.variants", f.variants.map((v) => {
          const weight = feat?.variants?.find((x) => x.value === v.value)?.weight;
          return h("span.variant", { class: v.control ? "control" : "" }, v.enabled ? v.label : `${v.label} (off)`, weight !== undefined ? h("span.muted", ` ${weight}%`) : null);
        })));
    })));
}

export function segmentsSection(detail) {
  const personas = detail.matrixSummary?.personas ?? [];
  const segments = detail.catalog?.segments ?? [];
  if (!personas.length && !segments.length) return null;
  const tested = new Set(personas.flatMap((p) => p.segments));
  const prio = (s) => { const v = Object.values(s.priorityByFeature ?? {}); return v.length ? Math.min(...v) : Infinity; };
  const sorted = [...segments].sort((a, b) => prio(a) - prio(b));
  return h("section.section", h("h2", "Who is tested"),
    h("p.lede", "Each version is seen by one kind of visitor. FlagMatrix gives the test visitor the real traits, then Flagsmith decides which segments they fall into, exactly as in production."),
    personas.length ? h("div.lines", personas.map((p) => h("div.seg-row.persona", h("div", h("strong", p.description), p.label !== p.description ? h("div.muted.small", p.label) : null),
      h("div.muted", p.segments.length ? ["Matches segment ", p.segments.join(", ")] : "No segment")))) : null,
    sorted.length ? h("details.disclosure", { style: { marginTop: "16px" }, open: sorted.length <= 4 },
      h("summary", `Segments in Flagsmith (${sorted.length})`),
      h("div.body", h("p.muted.small", "When a visitor is in several segments, the one with the lowest number wins."),
        h("div.lines", sorted.map((s) => h("div.seg-row", h("span.prio", Number.isFinite(prio(s)) ? `#${prio(s) + 1}` : ""),
          h("div", h("strong", s.name), tested.has(s.name) ? [" ", h("span.chip.pass", "Tested")] : null),
          h("div", s.plainEnglish ? cap(s.plainEnglish) : "No conditions")))))) : null);
}

export function experimentsSection(detail) {
  const exps = detail.catalog?.experiments ?? [];
  if (!exps.length) return null;
  return h("section.section", h("h2", "Experiments"),
    h("p.lede", "Running experiments are protected: FlagMatrix never sends them test visitors, and tells you when a broken version would skew a result."),
    h("div.lines", exps.map((e) => h("div",
      h("div.flag-name", e.name, h("span.chip", e.status)),
      h("div.muted.small", `Splits traffic on ${e.feature}`),
      h("div.split", { role: "img", "aria-label": e.variants.map((v) => `${v.label} ${v.weight ?? "?"}%`).join(", ") }, e.variants.map((v) => h("i", { style: { flex: `${v.weight ?? 1} 0 0` } }))),
      h("div.legend", e.variants.map((v) => h("span", `${v.label} ${v.weight ?? "?"}%`))),
      e.metrics?.length ? h("div.muted.small", { style: { marginTop: "6px" } }, `Measures ${e.metrics.join(", ")}`) : null))));
}

export function reductionLine(plan) {
  if (!plan) return "";
  if (plan.strategy === "exhaustive") return `${plural(plan.count, "version")} will run. That is every combination.`;
  return `${plural(plan.count, "version")} will run, out of ${plan.totalCombinations} possible combinations. Smart reduction keeps the fewest versions that still try every pair of settings together at least once.`;
}

export function versionList(plan) {
  return h("ul.version-list", plan.tiles.map((t) => h("li", h("span", t.sentence), t.baseline ? h("span.chip", "Normal settings") : t.extra ? h("span.chip", "Extra") : null)));
}

export function techDetails(items) {
  return h("details.disclosure", h("summary", "Technical details"), h("div.body", items));
}
