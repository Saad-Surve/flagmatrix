// Shared building blocks: stepper, flow line, highlight box, catalog tables, technical details.
import { h } from "../dom.js";
import { plural } from "../format.js";
import { friendlyLabel, humanize } from "../describe.js";

export const SETUP_STEPS = ["Connect Flagsmith", "Pick environment", "App address", "Flow", "Review"];
export function stepper(current) {
  return h("ol.stepper", { "aria-label": "Setup progress" }, SETUP_STEPS.map((label, i) =>
    h("li", { class: i < current ? "done" : "", "aria-current": i === current ? "step" : null }, label)));
}

export function flowLine(summary, label = null) {
  if (!summary) return null;
  return h("p.flow-inline",
    label ? h("span.flow-name", `${label}:`) : null,
    summary.split(" → ").map((step, index) =>
      h("span.flow-step", index ? h("span.arrow", { "aria-hidden": "true" }, "→") : null, step)));
}

/** Absolutely positioned outline for the element that covers the target (needs failure.box + viewport). */
export function highlight(failure, viewport) {
  const b = failure?.box;
  if (!b || !viewport || ![b.x, b.y, b.width, b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0) return [];
  const pct = (v, total) => `${Math.min(100, Math.max(0, (v / total) * 100))}%`;
  const style = { left: pct(b.x, viewport.width), top: pct(b.y, viewport.height), right: pct(viewport.width - b.x - b.width, viewport.width), bottom: pct(viewport.height - b.y - b.height, viewport.height) };
  return [h("div.hl", { style, "data-testid": "failure-box", "aria-hidden": "true" })];
}

// ---- catalog: flags, segments, experiments as clean tables ------------------------------------

const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

/** Traffic share per variant value of a feature: from the experiment or the feature; the control gets what is left. */
export function weightsOf(detail, feature, variants) {
  const out = new Map();
  const exp = detail.catalog?.experiments?.find((e) => e.feature === feature);
  const feat = detail.catalog?.features?.find((x) => x.name === feature);
  for (const v of [...(feat?.variants ?? []), ...(exp?.variants ?? [])]) {
    if (v.weight !== undefined && v.weight !== null) out.set(String(v.value), v.weight);
  }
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
  const expsByFeature = new Map((detail.catalog?.experiments ?? []).map((e) => [e.feature, e]));

  return h("section.section",
    h("div.section-head", h("h2", "Flags and variants")),
    h("p.section-lede", "FlagMatrix forces each variant in turn to verify what visitors experience."),
    h("div.table-wrap",
      h("table.data-table",
        h("thead", h("tr", h("th", "Flag"), h("th", "Variants"), h("th", "Experiment"))),
        h("tbody", flags.map((f) => {
          const weights = weightsOf(detail, f.feature, f.variants);
          const exp = expsByFeature.get(f.feature);
          return h("tr",
            h("td",
              h("div.cell-title", f.label || humanize(f.feature)),
              h("div.cell-sub", h("code", f.feature)),
              f.description ? h("div.cell-sub", f.description) : null),
            h("td",
              h("div.variant-list", f.variants.map((v) => {
                const weight = weights.get(String(v.value ?? v.id));
                const name = v.enabled ? v.label : `${v.label} (off)`;
                return h("span.variant-item", { class: v.control ? "is-control" : "", title: v.control ? "Control (default setting)" : null },
                  name,
                  v.control ? h("span.xs.muted", "(default)") : null,
                  weight !== undefined ? h("span.xs.muted.tabular", `${weight}%`) : null);
              })),
              exp?.variants?.length
                ? h("div.split-bar", { role: "img", "aria-label": exp.variants.map((v) => `${friendlyLabel(v.label, v.value)} ${v.weight ?? "?"}%`).join(", ") },
                  exp.variants.map((v) => h("i", { style: { flex: `${v.weight ?? 1} 0 0` } })))
                : null),
            h("td",
              exp || f.experiment
                ? [
                  h("div", `In experiment: ${exp?.name ?? f.experiment}`),
                  exp?.metrics?.length ? h("div.cell-sub", `Measures ${exp.metrics.map((m) => m.replace(/[_-]+/g, " ")).join(", ")}`) : null,
                ]
                : h("span.muted", "—")));
        })))));
}

/** Segments from the catalog, in the order Flagsmith applies them: the earliest priority across the flags they override. */
export function orderedSegments(detail) {
  const segments = detail.catalog?.segments ?? [];
  const score = (s) => { const v = Object.values(s.priorityByFeature ?? {}); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : Infinity; };
  return [...segments].sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}
const segmentName = (name) => /[_-]/.test(name) ? humanize(name) : name;
const segmentTitle = (s) => s.description?.trim() || segmentName(s.name);

function formatTraits(traits) {
  const entries = Object.entries(traits ?? {});
  if (!entries.length) return h("span.muted", "—");
  return h("div.trait-line", entries.map(([k, v]) => h("code", `${k}=${JSON.stringify(v)}`)));
}

export function segmentsSection(detail) {
  const personas = detail.matrixSummary?.personas ?? [];
  const rawPersonas = detail.matrix?.dimensions?.find((d) => d.kind === "persona")?.values ?? [];
  const traitsById = new Map(rawPersonas.map((v) => [v.id, v.traits ?? {}]));
  const segments = orderedSegments(detail);
  if (!personas.length && !segments.length) return null;
  const byName = new Map(segments.map((s) => [s.name, s]));
  const rank = (p) => { const i = segments.findIndex((s) => p.segments.includes(s.name)); return i < 0 ? 999 : i; };
  const sortedPersonas = [...personas].sort((a, b) => rank(a) - rank(b));
  const tested = new Set(personas.flatMap((p) => p.segments));
  const untested = segments.filter((s) => !tested.has(s.name));
  const overlapping = segments.filter((s) => Object.keys(s.priorityByFeature ?? {}).length);

  return h("section.section",
    h("div.section-head", h("h2", "Who is tested")),
    h("p.section-lede", "Each row is a test customer profile evaluated by Flagsmith using the same segment rules as production."),
    sortedPersonas.length ? h("div.table-wrap",
      h("table.data-table",
        h("thead", h("tr", h("th", "Customer type"), h("th", "Plain-English rule"), h("th", "Traits"))),
        h("tbody", sortedPersonas.map((p) => {
          const segs = p.segments.map((n) => byName.get(n)).filter(Boolean);
          const ruleText = segs.length
            ? segs.map((s) => (s.plainEnglish ? cap(s.plainEnglish) : "No conditions")).join("; ")
            : p.segments.length ? "Rule unavailable while Flagsmith is unreachable." : "Not in any segment (all flags at default).";
          const traits = Object.keys(p.traits ?? {}).length ? p.traits : traitsById.get(p.id);
          return h("tr",
            h("td", h("div.cell-title", p.description), p.segments.length ? h("div.cell-sub", p.segments.map(segmentName).join(", ")) : null),
            h("td.text-2", ruleText),
            h("td", formatTraits(traits)));
        })))) : null,
    overlapping.length > 1 ? h("p.precedence", h("strong", "Segment priority: "), "when a visitor matches multiple segments, Flagsmith applies ",
      overlapping.flatMap((s, i) => [i ? h("span.arrow", { "aria-hidden": "true" }, "→") : null, segmentTitle(s)])) : null,
    untested.length ? h("p.xs.muted", `Other segments in Flagsmith (${untested.length}): ${untested.map((s) => segmentName(s.name)).join(", ")}`) : null);
}

export function experimentsSection() {
  // Experiment information is now integrated directly into the Flags and variants table to avoid duplicate cards/sections.
  return null;
}

export function reductionLine(plan) {
  if (!plan) return "";
  const main = plan.mainCount ?? plan.count;
  const phone = plan.mobileExtraCount ?? 0;
  const other = (plan.extraCount ?? 0) - phone;
  const plus = [phone ? `${phone} on a phone` : "", other ? `${plural(other, "extra version")}` : ""].filter(Boolean).join(" and ");
  const tail = plus ? `, plus ${plus}` : "";
  if (main >= plan.totalCombinations) return `${plural(main, "version")} cover${main === 1 ? "s" : ""} ${main === 1 ? "the one possible combination" : `all ${plan.totalCombinations} combinations`}${tail}.`;
  return `${plural(main, "version")} cover every pair of settings out of ${plan.totalCombinations} possible combinations${tail}.`;
}

export function versionList(plan) {
  return h("ul.version-list", plan.tiles.map((t) => h("li", h("span", t.sentence), t.extra ? h("span.xs.muted", t.viewport || "Extra") : null)));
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
