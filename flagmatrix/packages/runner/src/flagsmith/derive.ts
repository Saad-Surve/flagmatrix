/**
 * Pure matrix-generation logic: every segment becomes a persona whose traits are
 * derived so the persona lands in exactly that segment; feature states become
 * forced flag values. No I/O.
 */
import type { Matrix } from "@flagmatrix/contracts";

// ---------------------------------------------------------------- types

export type Scalar = string | number | boolean;
export interface Condition { property: string; operator: string; value?: string | null }
export interface Rule { type: string; rules?: Rule[]; conditions?: Condition[] }
export interface Segment { id?: number; name: string; rules: Rule[] }
export type Traits = Record<string, Scalar>;
export interface Persona { id: string; label: string; traits: Traits; segment: string | null }

const ABSENT = Symbol("absent");
type Assigned = Map<string, Scalar | typeof ABSENT>;

// ---------------------------------------------------------------- small helpers

export function slugify(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
  return slug || "value";
}

export function titleCase(value: string): string {
  return value.replace(/[_-]+/g, " ").trim().split(/\s+/).filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

/** Flagsmith stores everything as strings; "true"/"false" and numerics become real types. */
export function coerce(value: string | number | boolean | null | undefined): Scalar {
  if (typeof value === "boolean" || typeof value === "number") return value;
  if (value === null || value === undefined) return "";
  const text = String(value).trim();
  if (text.toLowerCase() === "true") return true;
  if (text.toLowerCase() === "false") return false;
  if (text !== "" && /^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return String(value);
}

// ---------------------------------------------------------------- value labelling

/** Human label for a feature value. JSON config uses its own `label` field when it has one. */
export function labelValue(value: unknown, enabled = true): string {
  if (value === null || value === undefined || value === "") return enabled ? "On" : "Off";
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") return String(value);
  const text = String(value);
  if (/^\s*[{[]/.test(text)) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const name = typeof record.label === "string" ? record.label : typeof record.name === "string" ? record.name : null;
        const extras = Object.entries(record)
          .filter(([key, v]) => key !== "label" && key !== "name" && (typeof v === "number" || typeof v === "string"))
          .slice(0, 2).map(([key, v]) => `${key}=${v}`);
        if (name) return extras.length ? `${name} (${extras.join(", ")})` : name;
        if (extras.length) return extras.join(", ");
      }
    } catch { /* fall through */ }
    return text.length > 28 ? `${text.slice(0, 25)}...` : text;
  }
  if (/^[a-z0-9]+([_-][a-z0-9]+)*$/i.test(text)) return titleCase(text);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

/** Stable, contract-valid id for a feature value. */
export function valueId(value: unknown, enabled: boolean, label: string): string {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    const on = typeof value === "boolean" ? value : enabled;
    return on ? "on" : "off";
  }
  if (typeof value === "string" && /^[a-z0-9][a-z0-9_-]*$/i.test(value)) return value.toLowerCase();
  if (typeof value === "string" && /^\s*\{/.test(value)) {
    try {
      const parsed = JSON.parse(value) as Record<string, unknown>;
      const name = typeof parsed.label === "string" ? parsed.label : typeof parsed.name === "string" ? parsed.name : null;
      if (name) return slugify(name);
    } catch { /* fall through */ }
  }
  return slugify(label);
}

export function dedupeIds<T extends { id: string }>(items: T[]): T[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const n = (seen.get(item.id) ?? 0) + 1;
    seen.set(item.id, n);
    return n === 1 ? item : { ...item, id: `${item.id}-${n}` };
  });
}

export function dimensionLabel(featureName: string, experiment: boolean): string {
  return `${titleCase(featureName)}${experiment ? " (experiment)" : ""}`;
}

// ---------------------------------------------------------------- segment evaluation (local mirror of Flagsmith)

function cmpNumber(trait: Scalar, value: string, test: (a: number, b: number) => boolean): boolean {
  const a = Number(trait);
  const b = Number(value);
  return !Number.isNaN(a) && !Number.isNaN(b) && test(a, b);
}

function looseEqual(trait: Scalar, value: string | null | undefined): boolean {
  const target = coerce(value);
  if (typeof trait === typeof target) return trait === target;
  return String(trait).toLowerCase() === String(target).toLowerCase();
}

export function evaluateCondition(condition: Condition, traits: Traits): boolean {
  const trait = traits[condition.property];
  const value = condition.value ?? "";
  if (condition.operator === "IS_SET") return trait !== undefined;
  if (condition.operator === "IS_NOT_SET") return trait === undefined;
  if (trait === undefined) return false;
  switch (condition.operator) {
    case "EQUAL": return looseEqual(trait, value);
    case "NOT_EQUAL": return !looseEqual(trait, value);
    case "GREATER_THAN": return cmpNumber(trait, value, (a, b) => a > b);
    case "GREATER_THAN_INCLUSIVE": return cmpNumber(trait, value, (a, b) => a >= b);
    case "LESS_THAN": return cmpNumber(trait, value, (a, b) => a < b);
    case "LESS_THAN_INCLUSIVE": return cmpNumber(trait, value, (a, b) => a <= b);
    case "IN": return value.split(",").map((v) => v.trim()).includes(String(trait));
    case "NOT_IN": return !value.split(",").map((v) => v.trim()).includes(String(trait));
    case "CONTAINS": return String(trait).includes(value);
    case "NOT_CONTAINS": return !String(trait).includes(value);
    case "REGEX": try { return new RegExp(value).test(String(trait)); } catch { return false; }
    default: return false;
  }
}

export function evaluateRule(rule: Rule, traits: Traits): boolean {
  const children: boolean[] = [
    ...(rule.conditions ?? []).map((c) => evaluateCondition(c, traits)),
    ...(rule.rules ?? []).map((r) => evaluateRule(r, traits)),
  ];
  if (children.length === 0) return true;
  if (rule.type === "ANY") return children.some(Boolean);
  if (rule.type === "NONE") return !children.some(Boolean);
  return children.every(Boolean);
}

export function evaluateSegment(segment: Segment, traits: Traits): boolean {
  return segment.rules.every((rule) => evaluateRule(rule, traits));
}

const UNSUPPORTED = new Set(["PERCENTAGE_SPLIT", "MODULO"]);

export function unsupportedOperators(segment: Segment): string[] {
  const found = new Set<string>();
  const walk = (rule: Rule): void => {
    for (const c of rule.conditions ?? []) if (UNSUPPORTED.has(c.operator) || !KNOWN.has(c.operator)) found.add(c.operator);
    (rule.rules ?? []).forEach(walk);
  };
  segment.rules.forEach(walk);
  return [...found];
}

const KNOWN = new Set([
  "EQUAL", "NOT_EQUAL", "GREATER_THAN", "GREATER_THAN_INCLUSIVE", "LESS_THAN", "LESS_THAN_INCLUSIVE",
  "IN", "NOT_IN", "CONTAINS", "NOT_CONTAINS", "IS_SET", "IS_NOT_SET", "REGEX",
  "PERCENTAGE_SPLIT", "MODULO",
]);

// ---------------------------------------------------------------- trait derivation

const NEGATE: Record<string, string> = {
  EQUAL: "NOT_EQUAL", NOT_EQUAL: "EQUAL",
  GREATER_THAN: "LESS_THAN_INCLUSIVE", LESS_THAN_INCLUSIVE: "GREATER_THAN",
  GREATER_THAN_INCLUSIVE: "LESS_THAN", LESS_THAN: "GREATER_THAN_INCLUSIVE",
  IN: "NOT_IN", NOT_IN: "IN", CONTAINS: "NOT_CONTAINS", NOT_CONTAINS: "CONTAINS",
  IS_SET: "IS_NOT_SET", IS_NOT_SET: "IS_SET",
};

/** A value that satisfies `operator value`, or undefined when none can be produced. */
function witness(operator: string, raw: string | null | undefined): Scalar | typeof ABSENT | undefined {
  const value = raw ?? "";
  const typed = coerce(value);
  const num = Number(value);
  switch (operator) {
    case "EQUAL": return typed;
    case "NOT_EQUAL":
      if (typeof typed === "boolean") return !typed;
      if (typeof typed === "number") return typed + 1;
      return `not_${value}`;
    case "GREATER_THAN": return Number.isNaN(num) ? undefined : num + 1;
    case "GREATER_THAN_INCLUSIVE": return Number.isNaN(num) ? undefined : num;
    case "LESS_THAN": return Number.isNaN(num) ? undefined : num - 1;
    case "LESS_THAN_INCLUSIVE": return Number.isNaN(num) ? undefined : num;
    case "IN": { const first = value.split(",").map((v) => v.trim()).find(Boolean); return first === undefined ? undefined : coerce(first); }
    case "NOT_IN": return "not_in_list";
    case "CONTAINS": return value;
    case "NOT_CONTAINS": return value.includes("other") ? "unrelated" : "other";
    case "IS_SET": return typeof typed === "number" ? typed : "set";
    case "IS_NOT_SET": return ABSENT;
    case "REGEX": return regexWitness(value);
    default: return undefined;
  }
}

/** Best-effort: try the pattern with anchors/escapes stripped, plus a few simple shapes. */
export function regexWitness(pattern: string): string | undefined {
  let re: RegExp;
  try { re = new RegExp(pattern); } catch { return undefined; }
  const literal = pattern.replace(/^\^/, "").replace(/\$$/, "").replace(/\\(.)/g, "$1");
  const candidates = [literal, literal.replace(/[.*+?]+$/, ""), literal.replace(/\(([^|)]+)[^)]*\)/g, "$1"), "a", "1", "a@example.com"];
  return candidates.find((candidate) => re.test(candidate));
}

function conditionHolds(operator: string, raw: string | null | undefined, property: string, got: Scalar | typeof ABSENT): boolean {
  const traits: Traits = got === ABSENT ? {} : { [property]: got };
  return evaluateCondition({ property, operator, value: raw }, traits);
}

function satisfyCondition(c: Condition, negate: boolean, assigned: Assigned): boolean {
  const operator = negate ? (NEGATE[c.operator] ?? (c.operator === "REGEX" ? "NOT_REGEX" : c.operator)) : c.operator;
  if (operator === "NOT_REGEX") {
    const existing = assigned.get(c.property);
    const candidate = existing ?? "no_match_zz";
    if (candidate === ABSENT || evaluateCondition({ property: c.property, operator: "REGEX", value: c.value }, { [c.property]: candidate })) return false;
    assigned.set(c.property, candidate);
    return true;
  }
  if (!KNOWN.has(operator) || UNSUPPORTED.has(operator)) return false;
  if (assigned.has(c.property)) return conditionHolds(operator, c.value, c.property, assigned.get(c.property)!);
  const wanted = witness(operator, c.value);
  if (wanted === undefined) return false;
  assigned.set(c.property, wanted);
  return true;
}

function satisfyRule(rule: Rule, negate: boolean, assigned: Assigned): boolean {
  const type = rule.type;
  // All = every child must hold, any = at least one child.
  const all = (type === "ALL" && !negate) || (type === "ANY" && negate) || (type === "NONE" && !negate);
  const childNegate = type === "NONE" ? !negate : negate;
  const children: Array<() => (a: Assigned) => boolean> = [
    ...(rule.conditions ?? []).map((c) => () => (a: Assigned) => satisfyCondition(c, childNegate, a)),
    ...(rule.rules ?? []).map((r) => () => (a: Assigned) => satisfyRule(r, childNegate, a)),
  ];
  if (children.length === 0) return true;
  if (all) return children.every((child) => child()(assigned));
  for (const child of children) {
    const attempt: Assigned = new Map(assigned);
    if (child()(attempt)) {
      attempt.forEach((v, k) => assigned.set(k, v));
      return true;
    }
  }
  return false;
}

/** Traits that satisfy a segment's rules, or null if that cannot be derived (e.g. PERCENTAGE_SPLIT). */
export function satisfySegment(segment: Segment): Map<string, Scalar | typeof ABSENT> | null {
  if (unsupportedOperators(segment).length) return null;
  const assigned: Assigned = new Map();
  for (const rule of segment.rules) if (!satisfyRule(rule, false, assigned)) return null;
  return assigned;
}

export function allTraitKeys(segments: Segment[]): string[] {
  const keys = new Set<string>();
  const walk = (rule: Rule): void => {
    for (const c of rule.conditions ?? []) keys.add(c.property);
    (rule.rules ?? []).forEach(walk);
  };
  segments.forEach((s) => s.rules.forEach(walk));
  return [...keys].sort();
}

/** Candidate values for a trait key that does not matter to the persona's own segment. */
function fillCandidates(key: string, segments: Segment[]): Scalar[] {
  const out: Scalar[] = [];
  const seen = new Set<string>();
  const push = (value: Scalar | typeof ABSENT | undefined): void => {
    if (value === undefined || value === ABSENT) return;
    const k = `${typeof value}:${String(value)}`;
    if (!seen.has(k)) { seen.add(k); out.push(value); }
  };
  const conds: Condition[] = [];
  const walk = (rule: Rule): void => {
    for (const c of rule.conditions ?? []) if (c.property === key) conds.push(c);
    (rule.rules ?? []).forEach(walk);
  };
  segments.forEach((s) => s.rules.forEach(walk));
  for (const c of conds) push(witness(c.operator, c.value)); // realistic existing values first
  for (const c of conds) {
    const neg = NEGATE[c.operator];
    if (neg) push(witness(neg, c.value));
  }
  push("other");
  return out;
}

/**
 * Personas: one per derivable segment plus "No segment". Keys the persona's own
 * segment does not constrain are filled with values that avoid every other segment.
 */
export function derivePersonas(segments: Segment[]): { personas: Persona[]; warnings: string[] } {
  const warnings: string[] = [];
  const keys = allTraitKeys(segments);
  const usable = segments.filter((segment) => {
    const bad = unsupportedOperators(segment);
    if (bad.length) { warnings.push(`segment "${segment.name}" skipped: unsupported operator(s) ${bad.join(", ")}`); return false; }
    return true;
  });

  const build = (segment: Segment | null): Persona | null => {
    const assigned = segment ? satisfySegment(segment) : new Map<string, Scalar | typeof ABSENT>();
    if (!assigned) { warnings.push(`segment "${segment?.name}" skipped: could not derive traits satisfying its rules`); return null; }
    const traits: Traits = {};
    const fixed = new Set<string>();
    for (const [k, v] of assigned) { fixed.add(k); if (v !== ABSENT) traits[k] = v; }
    const others = usable.filter((s) => s !== segment);
    const matches = (t: Traits): number => others.filter((s) => evaluateSegment(s, t)).length;
    for (const key of keys) {
      if (fixed.has(key)) continue;
      let best: { value: Scalar | undefined; score: number } = { value: undefined, score: matches(traits) }; // absent trait is a candidate too, but least preferred
      let bestIsAbsent = true;
      for (const candidate of fillCandidates(key, usable)) {
        const score = matches({ ...traits, [key]: candidate });
        if (bestIsAbsent ? score <= best.score : score < best.score) { best = { value: candidate, score }; bestIsAbsent = false; }
      }
      if (best.value !== undefined) traits[key] = best.value;
    }
    const persona: Persona = segment
      ? { id: slugify(segment.name), label: titleCase(segment.name), traits, segment: segment.name }
      : { id: "no_segment", label: "No segment", traits, segment: null };
    const landed = usable.filter((s) => evaluateSegment(s, traits)).map((s) => s.name);
    const expected = segment ? [segment.name] : [];
    if (landed.length !== expected.length || landed.some((n, i) => n !== expected[i])) {
      warnings.push(`persona "${persona.id}" also matches/misses segments locally: [${landed.join(", ")}] (wanted [${expected.join(", ")}]); segments overlap or conflict`);
    }
    return persona;
  };

  const personas: Persona[] = [];
  for (const segment of usable) { const p = build(segment); if (p) personas.push(p); }
  const none = build(null);
  if (none) personas.push(none);
  return { personas: dedupeIds(personas), warnings };
}

// ---------------------------------------------------------------- flag dimensions (pure part)

export interface FeatureStateLite { enabled: boolean; value: unknown; fromOverride?: boolean }
export interface FlagValueOut { id: string; label: string; enabled: boolean; value?: string | number | boolean | null; control?: boolean }

/** Distinct (enabled, value) pairs for a STANDARD feature; first entry is the environment's own state (control). */
export function standardValues(states: FeatureStateLite[]): FlagValueOut[] {
  const hasValue = states.some((s) => s.value !== null && s.value !== undefined && s.value !== "");
  const out: FlagValueOut[] = [];
  const seen = new Set<string>();
  const add = (enabled: boolean, value: unknown, control: boolean): void => {
    const scalar = value === undefined ? null : (value as FlagValueOut["value"]);
    const key = hasValue ? `${enabled}|${JSON.stringify(scalar)}` : String(enabled);
    if (seen.has(key)) return;
    seen.add(key);
    const label = labelValue(hasValue ? scalar : null, enabled);
    const item: FlagValueOut = { id: valueId(hasValue ? scalar : null, enabled, label), label: hasValue && !enabled ? `${label} (off)` : label, enabled };
    if (hasValue) item.value = scalar;
    if (control) item.control = true;
    out.push(item);
  };
  states.forEach((s, i) => add(s.enabled, s.value, i === 0));
  if (!hasValue && out.length === 1) add(!out[0]!.enabled, null, false);
  return dedupeIds(out);
}

export function multivariateValues(
  env: FeatureStateLite,
  options: Array<{ value: unknown }>,
): FlagValueOut[] {
  const control: FlagValueOut = {
    id: "", label: "", enabled: env.enabled, value: env.value as FlagValueOut["value"], control: true,
  };
  const rows: FlagValueOut[] = [control];
  for (const option of options) rows.push({ id: "", label: "", enabled: true, value: option.value as FlagValueOut["value"] });
  const seen = new Set<string>();
  const unique = rows.filter((row) => { const k = JSON.stringify(row.value); if (seen.has(k)) return false; seen.add(k); return true; });
  return dedupeIds(unique.map((row) => {
    const label = labelValue(row.value, row.enabled);
    return { ...row, label, id: valueId(row.value, row.enabled, label) };
  }));
}

// ---------------------------------------------------------------- extra tile remapping

export interface RemapContext {
  /** Dimensions of the matrix the tiles came from; lets persona picks be matched by traits. */
  sourceDimensions?: Matrix["dimensions"];
  /** Flagsmith segments the personas were generated from. */
  segments?: Segment[];
}

/**
 * Keep copied extraTiles valid. Each pick is remapped by exact id, then unique id prefix; persona picks
 * are then matched by traits (the generated persona whose segment the old persona's traits satisfy, or
 * failing that the closest trait overlap). A pick that cannot be mapped is dropped on its own, and the
 * tile stays with its remaining picks (dimensions without a pick default to baseline).
 */
export function remapExtraTiles(
  extraTiles: Matrix["extraTiles"], dimensions: Matrix["dimensions"], context: RemapContext = {},
): { tiles: Matrix["extraTiles"]; warnings: string[] } {
  const warnings: string[] = [];
  const tiles: Matrix["extraTiles"] = [];
  const unique = (ids: string[], wanted: string): string | undefined => {
    if (ids.includes(wanted)) return wanted;
    const hits = ids.filter((id) => id.startsWith(wanted) || wanted.startsWith(id));
    return hits.length === 1 ? hits[0] : undefined;
  };
  const traitsMatch = (dim: Matrix["dimensions"][number], oldTraits: Traits): string | undefined => {
    if (dim.kind !== "persona") return undefined;
    const bySegment = dim.values.find((v) => {
      const segment = context.segments?.find((candidate) => candidate.name === v.id);
      return segment ? evaluateSegment(segment, oldTraits) : false;
    });
    if (bySegment) return bySegment.id;
    // No segment satisfied (or no segments known): closest overlap of equal traits, only when unambiguous and non-zero.
    const scored = dim.values.map((v) => ({
      id: v.id,
      score: Object.entries(oldTraits).filter(([key, value]) => (v.traits as Traits)[key] === value).length,
    })).sort((x, y) => y.score - x.score);
    if (scored[0] && scored[0].score > 0 && scored[0].score > (scored[1]?.score ?? -1)) return scored[0].id;
    return undefined;
  };
  for (const tile of extraTiles) {
    if (tile.picks === "baseline") { tiles.push(tile); continue; }
    const picks: Record<string, string> = {};
    for (const [dimId, valId] of Object.entries(tile.picks)) {
      const dim = dimensions.find((d) => d.id === unique(dimensions.map((x) => x.id), dimId));
      if (!dim) { warnings.push(`extra tile "${tile.viewport.id}": dropped pick ${dimId}=${valId} (no such dimension in generated matrix)`); continue; }
      let match = unique(dim.values.map((v) => v.id), valId);
      let how = "";
      if (!match && dim.kind === "persona") {
        const oldPersona = context.sourceDimensions?.find((d) => d.id === dimId && d.kind === "persona")?.values.find((v) => v.id === valId);
        const oldTraits = oldPersona && "traits" in oldPersona ? oldPersona.traits as Traits : undefined;
        if (oldTraits) { match = traitsMatch(dim, oldTraits); how = " by traits"; }
      }
      if (!match) { warnings.push(`extra tile "${tile.viewport.id}": dropped pick ${dimId}=${valId} (not found in generated dimensions); using baseline`); continue; }
      if (how) warnings.push(`extra tile "${tile.viewport.id}": remapped ${dimId}=${valId} to ${match}${how}`);
      picks[dim.id] = match;
    }
    tiles.push({ ...tile, picks });
  }
  return { tiles, warnings };
}

