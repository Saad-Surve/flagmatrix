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

/** One step in the words a person would use: "Click Place order". */
export function describeStep(step) {
  if (step.label) return step.label;
  switch (step.action) {
    case "goto": return step.path === "/" ? "Open the home page" : `Open ${step.path}`;
    case "click": return `Click ${targetName(step.target)}`;
    case "fill": return `Type "${step.text}" into ${targetName(step.target)}`;
    case "expectVisible": return `Check ${targetName(step.target)} is visible`;
    case "expectText": return `Check ${targetName(step.target)} says "${step.text}"`;
    default: return humanize(step.action);
  }
}

/** "Add to cart → Checkout → Place order": labelled steps only, or every step when none is labelled. */
export function flowSummary(flow) {
  const steps = flow?.steps ?? [];
  const labelled = steps.filter((s) => s.label);
  const chosen = labelled.length ? labelled : steps;
  const parts = [];
  for (const s of chosen) {
    const text = describeStep(s);
    if (parts[parts.length - 1] !== text) parts.push(text);
  }
  return parts.join(" → ");
}


/** Join ["a","b","c"] -> "a, b and c". */
export function joinList(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Describe one tile (slot) from the matrix it came from.
 * who  = the persona's description (or label): "Free plan users in metro cities"
 * what = each forced flag, by flag and variant names: "get Express sheet in Checkout flow"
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
    flags.push({
      flag: dim.label || dim.feature,
      feature: dim.feature,
      variant: value.label,
      enabled: value.enabled !== false,
      control: Boolean(value.control),
      experiment: dim.experiment,
    });
  }

  const phrases = flags.map((f) => (f.enabled ? `get ${f.variant} in ${f.flag}` : `have ${f.flag} turned off`));
  const what = phrases.length ? joinList(phrases) : "";
  const vp = slot.viewport;
  const viewport = vp ? `${vp.label} (${vp.width} × ${vp.height})` : "";
  const mobile = Boolean(vp?.isMobile);

  let sentence = who;
  if (slot.baseline && flags.length) sentence = `${who} with every flag at its default`;
  else if (what) sentence = `${who} who ${what}`;
  if (!personaValue && !flags.length && slot.label) sentence = slot.label;
  if (mobile) sentence += ", on a phone";

  return {
    slotId: slot.id, label: slot.label, who, what, flags, sentence,
    viewport, mobile, baseline: Boolean(slot.baseline), extra: Boolean(slot.extra),
  };
}

/** Summarise a plan: every tile in plain English plus how much smart reduction saved. */
export function describePlan(plan, matrix) {
  return {
    strategy: plan.strategy,
    totalCombinations: plan.totalCombinations,
    count: plan.slots.length,
    tiles: plan.slots.map((slot) => describeTile(slot, matrix)),
  };
}

/** Plain-English summary of the matrix itself: personas and flags with their variants. */
export function describeMatrix(matrix) {
  if (!matrix) return null;
  return {
    name: matrix.name,
    personas: matrix.dimensions.filter((d) => d.kind === "persona").flatMap((d) =>
      d.values.map((v) => ({ id: v.id, label: v.label, description: v.description || v.label, segments: v.segments ?? [] }))),
    flags: matrix.dimensions.filter((d) => d.kind === "flag").map((d) => ({
      feature: d.feature, label: d.label, description: d.description, experiment: d.experiment,
      variants: d.values.map((v) => ({ id: v.id, value: v.value, label: v.label, enabled: v.enabled !== false, control: Boolean(v.control), description: v.description })),
    })),
    flows: (matrix.flows ?? []).map((f) => ({ id: f.id, label: f.label, description: f.description, summary: flowSummary(f), steps: f.steps.map(describeStep) })),
  };
}

