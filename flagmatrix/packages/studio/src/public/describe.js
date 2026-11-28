/**
 * Plain-English descriptions of what a matrix will test. Pure functions, no I/O,
 * so they are unit-tested directly (describe.test.js) and shared with the UI via the API.
 */

/** "place-order" / "place_order" -> "Place order" */
export function humanize(text) {
  const words = String(text ?? "").replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return words ? words[0].toUpperCase() + words.slice(1).toLowerCase() : "";
}

const targetName = (target) => humanize(target?.testId ?? target?.id ?? target?.css ?? "element");

/** Use the author's wording, or derive a readable label from the route or element. */
export function describeStep(step) {
  if (step.label?.trim()) return step.label.trim();
  const testName = humanize(step.target?.testId);
  switch (step.action) {
    case "goto": return step.path === "/" ? "Open the home page" : `Open ${step.path}`;
    case "click": return testName || `Click ${targetName(step.target)}`;
    case "fill": return testName || `Type "${step.text}" into ${targetName(step.target)}`;
    case "expectVisible": return testName || `Check ${targetName(step.target)} is visible`;
    case "expectText": return `Check ${targetName(step.target)} says "${step.text}"`;
    default: return humanize(step.action);
  }
}

/** Summarize each step in order, including steps without an explicit label. */
export function flowSummary(flow) {
  return (flow?.steps ?? []).map(describeStep).join(" → ");
}


/** Join ["a","b","c"] -> "a, b and c". */
export function joinList(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** "Express Sheet" (title-cased from express_sheet) -> "Express sheet"; labels a person wrote are kept as they are. */
export function friendlyLabel(label, value) {
  const text = String(label ?? "").trim();
  const raw = typeof value === "string" ? value : "";
  const humane = humanize(raw);
  if (text && raw && !/[a-z][A-Z]/.test(text) && /^[a-z0-9_ -]+$/.test(raw) && humane.toLowerCase() === text.toLowerCase().replace(/[-_]+/g, " ")) return humane;
  return text || humane;
}

/** The flag's name for people: "Checkout flow" (never "Checkout Flow (experiment)"; the experiment is shown as a badge). */
export function flagName(dim) {
  const label = String(dim?.label ?? "").replace(/\s*\(experiment\)\s*$/i, "").trim();
  const fromFeature = humanize(dim?.feature ?? "");
  if (!label || (fromFeature && label.toLowerCase() === fromFeature.toLowerCase())) return fromFeature || label;
  return label;
}

const GENERIC_TAIL = /\s+(flow|mode|config|configuration|flag|enabled|experiment|variant|feature)$/i;
const lowerFirst = (t) => (t && t[1] && t[1] === t[1].toLowerCase() ? t[0].toLowerCase() + t.slice(1) : t);

/** "Express sheet" + "Checkout flow" -> "Express sheet checkout"; "Classic" + "Checkout flow" -> "Classic checkout". */
export function variantPhrase(flag, variant, enabled = true) {
  if (!enabled) return `${flag} off`;
  const core = flag.replace(GENERIC_TAIL, "").trim();
  if (!core || core.toLowerCase() === flag.toLowerCase()) return `${flag}: ${lowerFirst(variant)}`;
  return variant.toLowerCase().includes(core.toLowerCase()) ? variant : `${variant} ${core.toLowerCase()}`;
}

/**
 * Describe one tile (slot) from the matrix it came from.
 * who  = the persona's description (or label): "Free-plan customers in metro cities"
 * what = what is forced, short: "Express sheet checkout"
 * sentence = "Free-plan customers in metro cities \u00b7 Express sheet checkout" (+ " \u00b7 on a phone")
 * onPhrase = the same for running text: "Free-plan customers in metro cities on express sheet checkout"
 */
export function describeTile(slot, matrix) {
  const dims = matrix?.dimensions ?? [];
  const persona = dims.find((d) => d.kind === "persona");
  const personaValue = persona?.values.find((v) => v.id === slot.picks?.[persona.id]);
  const who = personaValue ? (personaValue.description || personaValue.label) : "Everyone";

  const flags = [];
  for (const dim of dims) {
    if (dim.kind !== "flag") continue;
    const value = dim.values.find((v) => v.id === slot.picks?.[dim.id]);
    if (!value) continue;
    const flag = flagName(dim);
    const variant = friendlyLabel(value.label, value.value ?? value.id);
    flags.push({
      flag, feature: dim.feature, variant, enabled: value.enabled !== false, control: Boolean(value.control), experiment: dim.experiment,
      phrase: variantPhrase(flag, variant, value.enabled !== false),
    });
  }

  const what = slot.baseline ? "Normal settings" : joinList(flags.map((f) => f.phrase));
  const vp = slot.viewport;
  const viewport = vp ? `${vp.label} (${vp.width} \u00d7 ${vp.height})` : "";
  const mobile = Boolean(vp?.isMobile);

  let sentence = what ? `${who} \u00b7 ${what}` : who;
  let onPhrase = slot.baseline ? `${who} on normal settings` : what ? `${who} on ${lowerFirst(what)}` : who;
  if (!personaValue && !flags.length && slot.label) sentence = onPhrase = slot.label;
  if (mobile) sentence += " \u00b7 on a phone";

  return {
    slotId: slot.id, label: slot.label, who, what, flags, sentence, onPhrase,
    viewport, mobile, baseline: Boolean(slot.baseline), extra: Boolean(slot.extra),
  };
}

/** Summarise a plan: every tile in plain English plus how many versions cover the combinations and how many extras. */
export function describePlan(plan, matrix) {
  const extra = plan.slots.filter((s) => s.extra);
  return {
    strategy: plan.strategy,
    totalCombinations: plan.totalCombinations,
    count: plan.slots.length,
    mainCount: plan.slots.length - extra.length,
    extraCount: extra.length,
    mobileExtraCount: extra.filter((s) => s.viewport?.isMobile).length,
    tiles: plan.slots.map((slot) => describeTile(slot, matrix)),
  };
}

/** Plain-English effect of a broken version on a running experiment (personas: Map label -> description). */
export function impactText(impact, personas = new Map()) {
  const who = (impact.affectedPersonas ?? []).map((l) => personas.get(l) ?? l);
  const variant = friendlyLabel(impact.variantLabel ?? impact.variant, impact.variant);
  const share = impact.variantWeight != null ? ` (${impact.variantWeight}% of visitors)` : "";
  const metrics = joinList((impact.metricNames ?? []).map((name) => `“${name.replace(/[_-]+/g, " ")}”`));
  const people = who.length ? joinList(who) : "some visitors";
  const version = `The “${variant}” version${share}`;
  if (impact.severity === "invalidates") {
    return metrics
      ? `${version} is broken for ${people}, so the experiment will undercount ${metrics} for this version.`
      : `${version} is broken for ${people}, so the experiment can’t reliably measure how it performs.`;
  }
  return `${version} has a problem for ${people}, which may skew ${metrics ? `what the experiment reports for ${metrics}` : "the experiment’s results"}.`;
}

/** One caption -> a sentence: "Place order is disabled" -> "Place order is disabled." */
const sentenceEnd = (t) => String(t ?? "").trim().replace(/[.\s]+$/, "") + ".";

/**
 * Failed versions of a run as short lines that say WHICH version failed, identical failures grouped:
 * "Free-plan customers in metro cities on express sheet checkout \u2014 Loyalty upsell bar covers Place order button (on desktop and on a phone)."
 * failures: [{ slotId, caption }], tiles: describeTile results.
 */
export function describeFailures(failures, tiles) {
  const bySlot = new Map((tiles ?? []).map((t) => [t.slotId, t]));
  const groups = new Map();
  for (const f of failures ?? []) {
    const tile = bySlot.get(f.slotId);
    const base = tile?.onPhrase ?? f.label ?? f.slotId;
    const caption = f.caption || "This version failed";
    const key = `${base}\u0000${caption}`;
    const g = groups.get(key) ?? { base, caption, slotIds: [], phone: false, desktop: false };
    g.slotIds.push(f.slotId);
    if (tile?.mobile) g.phone = true; else g.desktop = true;
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => {
    const where = g.phone && g.desktop ? " (on desktop and on a phone)" : g.phone ? " (on a phone)" : "";
    const base = g.base[0].toUpperCase() + g.base.slice(1);
    return { slotIds: g.slotIds, text: `${base} \u2014 ${sentenceEnd(g.caption).slice(0, -1)}${where}.` };
  });
}

/** Plain-English summary of the matrix itself: personas and flags with their variants. */
export function describeMatrix(matrix) {
  if (!matrix) return null;
  return {
    name: matrix.name,
    personas: matrix.dimensions.filter((d) => d.kind === "persona").flatMap((d) =>
      d.values.map((v) => ({ id: v.id, label: v.label, description: v.description || v.label, segments: v.segments ?? [], traits: v.traits ?? {} }))),
    flags: matrix.dimensions.filter((d) => d.kind === "flag").map((d) => ({
      feature: d.feature, label: flagName(d), description: d.description, experiment: d.experiment,
      variants: d.values.map((v) => ({ id: v.id, value: v.value, label: friendlyLabel(v.label, v.value ?? v.id), enabled: v.enabled !== false, control: Boolean(v.control), description: v.description })),
    })),
    flows: (matrix.flows ?? []).map((f) => ({ id: f.id, label: f.label, description: f.description, summary: flowSummary(f), steps: f.steps.map(describeStep) })),
  };
}

