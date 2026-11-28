// Shared building blocks: stepper, safety badge, tiles with failure highlight, catalog sections.
import { h, icon, clear } from "../dom.js";
import { plural, safety } from "../format.js";
import { friendlyLabel, humanize } from "../describe.js";

export const SETUP_STEPS = ["Connect Flagsmith", "Pick environment", "App address", "Flow", "Review"];
export function stepper(current) {
  return h("ol.stepper", { "aria-label": "Setup progress" }, SETUP_STEPS.map((label, i) =>
    h("li", { class: i < current ? "done" : "", "aria-current": i === current ? "step" : null }, label)));
}

export function flowLine(summary) {
  if (!summary) return null;
  return h("p.flow-line", summary.split(" → ").map((step, index) =>
    h("span.flow-step", index ? h("span.arrow", { "aria-hidden": "true" }, "→") : null, step)));
}

export function safetyBadge(report) {
  const s = safety(report);
  return h(`div.safety.${s.tone}`, { role: "status" }, icon(s.tone === "ok" ? "shield" : "alert", 18), h("div.t", s.title), h("div.s", s.sub));
}

/** Absolutely positioned outline for the element that covers the target (needs failure.box + viewport). */
export function highlight(failure, viewport) {
  const b = failure?.box;
  if (!b || !viewport || ![b.x, b.y, b.width, b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0) return [];
  const pct = (v, total) => `${Math.min(100, Math.max(0, (v / total) * 100))}%`;
  const style = { left: pct(b.x, viewport.width), top: pct(b.y, viewport.height), right: pct(viewport.width - b.x - b.width, viewport.width), bottom: pct(viewport.height - b.y - b.height, viewport.height) };
  return [h("div.hl", { style, "data-testid": "failure-box", "aria-hidden": "true" })];
}

const STATUS_TEXT = { queued: "Waiting", running: "Testing", passed: "Passed", failed: "Failed", error: "Couldn't finish" };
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
  let lastSrc, lastStatus, lastFailure;
  function update(data) {
    const status = data.status ?? "queued";
    if (status === lastStatus && data.shot === lastSrc && data.failure === lastFailure) return;
    lastStatus = status;
    lastFailure = data.failure;
    el.className = `tile ${tone(status) === "fail" ? "fail" : ""}`;
    el.setAttribute("aria-label", `${tileInfo.sentence}. ${STATUS_TEXT[status] ?? status}${data.failure ? `. ${data.failure.caption}` : ""}. Open details`);
    clear(state);
    state.className = `state ${tone(status)}`;
    state.append(status === "running" ? h("span.spinner") : status === "passed" ? icon("check") : status === "failed" || status === "error" ? icon("cross") : h("span.dot"), STATUS_TEXT[status] ?? status);
    why.textContent = data.failure?.caption ?? "";
    if (!data.shot || data.shot !== lastSrc) {
      clear(shot).append(data.shot ? h("img", { src: data.shot, alt: "", loading: "lazy" })
        : h("div.ph", status === "queued" ? "Waiting to start" : status === "running" ? "Waiting for a screenshot" : "No screenshot"));
      lastSrc = data.shot;
    }
    shot.querySelector(".hl")?.remove();
    if (status === "failed" && data.shot) shot.append(...highlight(data.failure, vp));
  }
  update({ status: "queued" });
  return { el, update };
}

// ---- catalog: flags, segments, experiments in plain English ------------------------------------

const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

/** Traffic share per variant value of a feature: from the experiment or the feature; the control gets what is left. */
function weightsOf(detail, feature, variants) {
  const out = new Map();
  const exp = detail.catalog?.experiments?.find((e) => e.feature === feature);
  const feat = detail.catalog?.features?.find((x) => x.name === feature);
  for (const v of [...(feat?.variants ?? []), ...(exp?.variants ?? [])]) if (v.weight !== undefined && v.weight !== null) out.set(String(v.value), v.weight);
  const control = variants.find((v) => v.control);
  if (control && !out.has(String(control.value ?? control.id)) && variants.every((v) => v.control || out.has(String(v.value ?? v.id)))) {
    const rest = variants.filter((v) => !v.control).reduce((sum, v) => sum + out.get(String(v.value ?? v.id)), 0);
    if (rest <= 100) out.set(String(control.value ?? control.id), 100 - rest);
  }
  return out;
}

export function flagsSection(detail) {
  const flags = detail.matrixSummary?.flags ?? [];
  if (!flags.length) return null;
  return h("section.section", h("h2", "Flags and variants"),
    h("p.lede", "FlagMatrix switches each of these to every variant in turn, so you see what visitors would see. The dashed one is the normal setting."),
    h("div.lines", flags.map((f) => {
      const weights = weightsOf(detail, f.feature, f.variants);
      return h("div.flag-row",
        h("div", h("div.flag-name", f.label || humanize(f.feature), f.experiment ? h("span.chip.exp", "In experiment") : null),
          f.description ? h("div.muted.small.clamp", f.description) : null),
        h("div.variants", f.variants.map((v) => {
          const weight = weights.get(String(v.value ?? v.id));
          return h("span.variant", { class: v.control ? "control" : "", title: v.control ? "The normal setting" : null },
            v.enabled ? v.label : `${v.label} (off)`, weight !== undefined ? h("span.muted", `${weight}%`) : null);
        })));
    })));
}

/** Segments from the catalog, in the order Flagsmith applies them: the earliest priority across the flags they override. */
export function orderedSegments(detail) {
  const segments = detail.catalog?.segments ?? [];
  const score = (s) => { const v = Object.values(s.priorityByFeature ?? {}); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : Infinity; };
  return [...segments].sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}
const segmentName = (name) => /[_-]/.test(name) ? humanize(name) : name;
const segmentTitle = (s) => s.description?.trim() || segmentName(s.name);

export function segmentsSection(detail) {
  const personas = detail.matrixSummary?.personas ?? [];
  const segments = orderedSegments(detail);
  if (!personas.length && !segments.length) return null;
  const byName = new Map(segments.map((s) => [s.name, s]));
  const rank = (p) => { const i = segments.findIndex((s) => p.segments.includes(s.name)); return i < 0 ? 999 : i; };
  const sortedPersonas = [...personas].sort((a, b) => rank(a) - rank(b));
  const tested = new Set(personas.flatMap((p) => p.segments));
  const untested = segments.filter((s) => !tested.has(s.name));
  const overlapping = segments.filter((s) => Object.keys(s.priorityByFeature ?? {}).length);

  return h("section.section", h("h2", "Who is tested"),
    h("p.lede", "Each version is seen by one kind of visitor. FlagMatrix gives the test visitor that kind of customer's details, then Flagsmith decides which segments they fall into, exactly as in production."),
    sortedPersonas.length ? h("div.lines", sortedPersonas.map((p) => {
      const segs = p.segments.map((n) => byName.get(n)).filter(Boolean);
      return h("div.seg-row.persona",
        h("div", h("strong", p.description), p.segments.length ? h("div.small.muted", p.segments.map(segmentName).join(", ")) : null),
        h("div.muted", segs.length ? segs.map((s) => (s.plainEnglish ? cap(s.plainEnglish) : "No conditions")).join("; ")
          : p.segments.length ? "The segment's rule can't be shown while Flagsmith is unreachable."
          : "Not in any segment, so Flagsmith gives them every flag's normal setting."));
    })) : null,
    overlapping.length > 1 ? h("p.precedence", h("strong", "When someone is in several segments, "), "Flagsmith applies them in this order: ",
      overlapping.flatMap((s, i) => [i ? h("span.arrow", "\u2192") : null, segmentTitle(s)])) : null,
    untested.length ? h("details.disclosure", { style: { marginTop: "16px" } },
      h("summary", `Other segments in Flagsmith (${untested.length})`),
      h("div.body", h("div.lines", untested.map((s) => h("div.seg-row.persona", h("div", h("strong", segmentName(s.name)), s.description ? h("div.small.muted", s.description) : null),
        h("div.muted", s.plainEnglish ? cap(s.plainEnglish) : "No conditions")))))) : null);
}

export function experimentsSection(detail) {
  const exps = detail.catalog?.experiments ?? [];
  if (!exps.length) return null;
  const flagByFeature = new Map((detail.matrixSummary?.flags ?? []).map((f) => [f.feature, f]));
  return h("section.section", h("h2", "Experiments"),
    h("p.lede", "Running experiments are protected: FlagMatrix never sends them test visitors, and tells you when a broken version would skew a result."),
    h("div.lines", exps.map((e) => {
      const flag = flagByFeature.get(e.feature);
      const variants = e.variants.map((v) => ({ ...v, label: flag?.variants.find((x) => String(x.value ?? x.id) === String(v.value))?.label ?? friendlyLabel(v.label, v.value) }));
      return h("div",
        h("div.flag-name", e.name, h("span.chip", e.status)),
        h("div.muted.small", `Splits visitors between the variants of ${flag?.label ?? humanize(e.feature)}`),
        h("div.split", { role: "img", "aria-label": variants.map((v) => `${v.label} ${v.weight ?? "?"}%`).join(", ") }, variants.map((v) => h("i", { style: { flex: `${v.weight ?? 1} 0 0` } }))),
        h("div.legend", variants.map((v) => h("span", `${v.label} ${v.weight ?? "?"}%`))),
        e.metrics?.length ? h("div.muted.small", { style: { marginTop: "6px" } }, `Measures ${e.metrics.map((name) => name.replace(/[_-]+/g, " ")).join(", ")}`) : null);
    })));
}

export function reductionLine(plan) {
  if (!plan) return "";
  const main = plan.mainCount ?? plan.count;
  const phone = plan.mobileExtraCount ?? 0;
  const other = (plan.extraCount ?? 0) - phone;
  const plus = [phone ? `${phone} on a phone` : "", other ? `${plural(other, "extra version")}` : ""].filter(Boolean).join(" and ");
  const tail = plus ? `, plus ${plus}` : "";
  if (main >= plan.totalCombinations) return `${plural(main, "version")} cover${main === 1 ? "s" : ""} ${main === 1 ? "the one possible combination" : `all ${plan.totalCombinations} combinations`}${tail}.`;
  return `${plural(main, "version")} cover every pair of settings, out of ${plan.totalCombinations} possible combinations${tail}. Smart reduction keeps the fewest versions that still try every pair of settings together at least once.`;
}

export function versionList(plan) {
  return h("ul.version-list", plan.tiles.map((t) => h("li", h("span", t.sentence), t.extra ? h("span.chip", "Extra") : null)));
}

/** The failed versions of a run, one plain sentence each (which version, what broke). */
export function failureList(run, limit = 4) {
  const lines = run?.failureLines?.length ? run.failureLines.map((l) => l.text) : (run?.failingTiles ?? []).map((t) => `${t.label}: ${t.caption}`);
  if (!lines.length) return null;
  return h("ul.fail-lines", lines.slice(0, limit).map((t) => h("li", t)), lines.length > limit ? h("li.muted", `and ${lines.length - limit} more`) : null);
}

/** One plain sentence for a Flagsmith read failure (the raw reason stays in the second line). */
export function flagsmithTrouble(message) {
  const m = /Could not reach Flagsmith at (\S+?)(?::\s|$)/.exec(message ?? "");
  if (m) return { title: "Can't reach Flagsmith", text: `FlagMatrix can't reach Flagsmith at ${m[1]} right now, so the flags and segments below may be incomplete. Check that Flagsmith is running, then reload this page.` };
  if (/rejected the admin token|HTTP 40[13]/.test(message ?? "")) return { title: "Flagsmith turned FlagMatrix away", text: "Flagsmith rejected the admin token. Update FLAGSMITH_ADMIN_TOKEN and restart FlagMatrix." };
  return { title: "Couldn't read your flags from Flagsmith", text: message };
}

export function techDetails(items) {
  return h("details.disclosure", h("summary", "Technical details"), h("div.body", items));
}
