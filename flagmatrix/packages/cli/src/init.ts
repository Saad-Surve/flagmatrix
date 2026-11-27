/**
 * `flagmatrix init` — builds matrix.json from what actually exists in Flagsmith:
 * multivariate features (and any --feature) become forced flag dimensions, and
 * every segment becomes a persona whose traits are derived so the persona lands
 * in exactly that segment.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseMatrix, type Matrix } from "@flagmatrix/contracts";
import { generatePlan } from "@flagmatrix/runner";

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

// ---------------------------------------------------------------- network layer

export interface InitOptions {
  flagsmithApi: string;
  token: string;
  environmentKey: string;
  appUrl: string;
  browserApiUrl?: string;
  flowsFrom?: string;
  features: string[];
  out: string;
  name?: string;
}

interface Json { [key: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any

export async function resolveToken(explicit: string | undefined, env = process.env): Promise<string> {
  if (explicit) return explicit.trim();
  if (env.FLAGSMITH_ADMIN_TOKEN) return env.FLAGSMITH_ADMIN_TOKEN.trim();
  if (env.FLAGMATRIX_ADMIN_TOKEN) return env.FLAGMATRIX_ADMIN_TOKEN.trim();
  const file = env.FLAGMATRIX_ADMIN_TOKEN_FILE;
  if (file) {
    const match = (await readFile(file, "utf8")).match(/FLAGMATRIX_ADMIN_TOKEN=(\S+)/);
    if (!match) throw new Error(`No FLAGMATRIX_ADMIN_TOKEN=<token> line in ${file}`);
    return match[1]!;
  }
  throw new Error("init needs an admin token: --token, FLAGSMITH_ADMIN_TOKEN, or FLAGMATRIX_ADMIN_TOKEN_FILE");
}

export async function resolveEnvironmentKey(explicit: string | undefined, env = process.env): Promise<string> {
  if (explicit) return explicit.trim();
  if (env.FLAGSMITH_ENVIRONMENT_KEY) return env.FLAGSMITH_ENVIRONMENT_KEY.trim();
  if (env.FLAGMATRIX_SEED_FILE) {
    const seed = JSON.parse(await readFile(env.FLAGMATRIX_SEED_FILE, "utf8")) as { environmentKey?: string };
    if (seed.environmentKey) return seed.environmentKey;
    throw new Error(`No environmentKey in ${env.FLAGMATRIX_SEED_FILE}`);
  }
  throw new Error("init needs an environment key: --environment, FLAGSMITH_ENVIRONMENT_KEY, or FLAGMATRIX_SEED_FILE");
}

class Admin {
  constructor(private readonly base: string, private readonly token: string) {}
  async get(route: string): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const response = await fetch(`${this.base}${route}`, { headers: { authorization: `Token ${this.token}`, accept: "application/json" } });
    const text = await response.text();
    if (!response.ok) throw new Error(`GET ${route} -> HTTP ${response.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
  async list(route: string): Promise<Json[]> {
    const sep = route.includes("?") ? "&" : "?";
    let next: string | null = `${this.base}${route}${sep}page_size=100`;
    const out: Json[] = [];
    while (next) {
      const response: Response = await fetch(next, { headers: { authorization: `Token ${this.token}`, accept: "application/json" } });
      const text = await response.text();
      if (!response.ok) throw new Error(`GET ${route} -> HTTP ${response.status}: ${text.slice(0, 300)}`);
      const data: unknown = JSON.parse(text);
      if (Array.isArray(data)) return [...out, ...(data as Json[])];
      const page = data as { results?: Json[]; next?: string | null };
      out.push(...(page.results ?? []));
      next = page.next ?? null;
    }
    return out;
  }
}

/** featurestates expose {type, string_value, ...}; the identities API returns bare scalars. */
export function unwrapStateValue(raw: unknown): unknown {
  if (raw && typeof raw === "object") {
    const r = raw as Json;
    if (r.type === "int" || r.type === "integer") return r.integer_value ?? null;
    if (r.type === "bool" || r.type === "boolean") return r.boolean_value ?? null;
    return r.string_value ?? r.integer_value ?? r.boolean_value ?? null;
  }
  return raw ?? null;
}

interface FeatureInfo { id: number; name: string; type: string; initial_value: unknown; default_enabled: boolean; options: Array<{ value: unknown }> }

interface FeatureOverrides { multivariate?: boolean; env: FeatureStateLite; overrides: Array<{ segment: string; priority: number; enabled: boolean; value: unknown }> }

async function loadOverrides(admin: Admin, envId: number, feature: FeatureInfo): Promise<FeatureOverrides> {
  const [segments, states] = await Promise.all([
    admin.list(`/features/feature-segments/?environment=${envId}&feature=${feature.id}`),
    admin.list(`/features/featurestates/?environment=${envId}&feature=${feature.id}`),
  ]);
  const live = states.filter((s) => !s.deleted_at && !s.identity);
  const base = live.find((s) => !s.feature_segment);
  const env: FeatureStateLite = base
    ? { enabled: Boolean(base.enabled), value: unwrapStateValue(base.feature_state_value) ?? feature.initial_value ?? null }
    : { enabled: feature.default_enabled, value: feature.initial_value ?? null };
  const overrides = segments.flatMap((fs) => {
    const state = live.filter((s) => s.feature_segment === fs.id).sort((a, b) => (b.version ?? 0) - (a.version ?? 0))[0];
    return state ? [{ segment: String(fs.segment_name), priority: Number(fs.priority ?? 0), enabled: Boolean(state.enabled), value: unwrapStateValue(state.feature_state_value) }] : [];
  });
  return { env, overrides, multivariate: feature.type === "MULTIVARIATE" };
}

export interface BuildResult { matrix: Matrix; personas: Persona[]; warnings: string[]; notes: string[]; overrides: Map<string, FeatureOverrides>; segments: Segment[] }

export async function buildMatrix(options: InitOptions): Promise<BuildResult> {
  const warnings: string[] = [];
  const notes: string[] = [];
  const admin = new Admin(options.flagsmithApi.replace(/\/+$/, ""), options.token);

  const environment = (await admin.get(`/environments/${options.environmentKey}/`)) as Json;
  const projectId = Number(environment.project);
  const envId = Number(environment.id);
  notes.push(`environment "${environment.name}" (project ${projectId})`);

  const features: FeatureInfo[] = (await admin.list(`/projects/${projectId}/features/`)).map((f) => ({
    id: f.id, name: f.name, type: f.type, initial_value: f.initial_value, default_enabled: Boolean(f.default_enabled),
    options: (f.multivariate_options ?? []).map((o: Json) => ({ value: o.type === "int" ? o.integer_value : o.type === "bool" ? o.boolean_value : o.string_value })),
  }));
  const segments: Segment[] = (await admin.list(`/projects/${projectId}/segments/`))
    .filter((s) => !s.feature) // skip feature-specific/system segments
    .map((s) => ({ id: s.id, name: s.name, rules: s.rules ?? [] }));
  let experimentFeatures = new Set<string>();
  try {
    const experiments = await admin.list(`/environments/${options.environmentKey}/experiments/`);
    experimentFeatures = new Set(experiments.filter((e) => e.status === "running").map((e) => String(e.feature?.name)));
  } catch (error) {
    warnings.push(`could not list experiments (${error instanceof Error ? error.message : String(error)}); dimensions will not be marked`);
  }

  for (const name of options.features) if (!features.some((f) => f.name === name)) throw new Error(`--feature ${name}: no such feature in this project`);
  const chosen = features.filter((f) => f.type === "MULTIVARIATE" || options.features.includes(f.name));

  const overrides = new Map<string, FeatureOverrides>();
  for (const feature of features.filter((f) => chosen.includes(f) || segments.length)) {
    try { overrides.set(feature.name, await loadOverrides(admin, envId, feature)); } catch (error) {
      if (chosen.includes(feature)) throw error;
    }
  }

  const dimensions: Matrix["dimensions"] = [];
  const { personas, warnings: personaWarnings } = derivePersonas(segments);
  warnings.push(...personaWarnings);
  if (personas.length) dimensions.push({ id: "persona", kind: "persona", label: "User type", values: personas.map((p) => ({ id: p.id, label: p.label, traits: p.traits })) });

  for (const feature of chosen) {
    const data = overrides.get(feature.name);
    const env = data?.env ?? { enabled: feature.default_enabled, value: feature.initial_value ?? null };
    let values: FlagValueOut[];
    if (feature.type === "MULTIVARIATE") values = multivariateValues(env, feature.options);
    else values = standardValues([env, ...(data?.overrides ?? []).sort((a, b) => a.priority - b.priority).map((o) => ({ enabled: o.enabled, value: o.value }))]);
    if (values.length < 2) warnings.push(`feature "${feature.name}" has only one distinct value; it adds no combinations`);
    let id = slugify(feature.name);
    if (dimensions.some((d) => d.id === id)) id = `${id}-flag`;
    dimensions.push({
      id, kind: "flag", label: dimensionLabel(feature.name, experimentFeatures.has(feature.name)), feature: feature.name,
      values: values.map((v) => ({ id: v.id, label: v.label, enabled: v.enabled, ...(v.value !== undefined ? { value: v.value } : {}), ...(v.control ? { control: true } : {}) })),
    });
  }
  if (!dimensions.length) throw new Error("Nothing to test: no segments and no multivariate features (use --feature <name>)");
  if (!dimensions.some((d) => d.kind === "flag")) warnings.push("no flag dimensions: no multivariate features found; pass --feature <name> for standard flags");

  let flows: Matrix["flows"] = [{ id: "smoke", label: "Page loads", steps: [{ action: "goto", path: "/" }] }];
  let extra: Pick<Partial<Matrix>, "viewport" | "assertions" | "extraTiles"> = {};
  let name = options.name;
  if (options.flowsFrom) {
    const source = parseMatrix(JSON.parse(await readFile(options.flowsFrom, "utf8")) as unknown);
    flows = source.flows;
    const remapped = remapExtraTiles(source.extraTiles, dimensions, { sourceDimensions: source.dimensions, segments });
    warnings.push(...remapped.warnings);
    extra = { viewport: source.viewport, assertions: source.assertions, extraTiles: remapped.tiles };
    name ??= source.name;
  } else {
    notes.push("hint: only a starter 'smoke' flow was written. Add your own steps or re-run with --flows-from <existing matrix.json>.");
  }

  const matrix = parseMatrix({
    version: 1,
    name: name ?? `${String(environment.name)} matrix`,
    app: { baseUrl: options.appUrl },
    flagsmith: { apiUrl: options.browserApiUrl ?? options.flagsmithApi, environmentKey: options.environmentKey },
    dimensions,
    flows,
    strategy: { mode: "auto", exhaustiveMax: 6 },
    ...extra,
  });
  return { matrix, personas, warnings, notes, overrides, segments };
}

// ---------------------------------------------------------------- verification against real Flagsmith

/** Expected state of a feature for a persona: highest-priority matching override, else environment state. */
export function expectedState(data: FeatureOverrides, segments: Segment[], traits: Traits): { enabled: boolean; value: unknown } {
  for (const o of [...data.overrides].sort((a, b) => a.priority - b.priority)) {
    const segment = segments.find((s) => s.name === o.segment);
    if (segment && evaluateSegment(segment, traits)) return { enabled: o.enabled, value: o.value };
  }
  return { enabled: data.env.enabled, value: data.env.value };
}

export async function verifyPersonas(
  apiUrl: string, environmentKey: string, personas: Persona[], segments: Segment[], overrides: Map<string, FeatureOverrides>,
): Promise<Array<{ persona: string; ok: boolean; detail: string }>> {
  const results: Array<{ persona: string; ok: boolean; detail: string }> = [];
  for (const persona of personas) {
    try {
      const response = await fetch(`${apiUrl.replace(/\/+$/, "")}/identities/`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-environment-key": environmentKey },
        body: JSON.stringify({
          identifier: `fm-init-${crypto.randomUUID()}`,
          transient: true, // nothing is stored
          traits: Object.entries(persona.traits).map(([trait_key, trait_value]) => ({ trait_key, trait_value })),
        }),
      });
      if (!response.ok) { results.push({ persona: persona.id, ok: false, detail: `HTTP ${response.status}` }); continue; }
      const body = (await response.json()) as { flags?: Array<{ feature: { name: string }; enabled: boolean; feature_state_value: unknown }> };
      const bad: string[] = [];
      let checked = 0;
      for (const [feature, data] of overrides) {
        if (!data.overrides.length || data.multivariate) continue; // MV buckets are random per identity
        const got = body.flags?.find((f) => f.feature.name === feature);
        if (!got) continue;
        checked++;
        const want = expectedState(data, segments, persona.traits);
        const sameValue = JSON.stringify(want.value ?? null) === JSON.stringify(got.feature_state_value ?? null);
        if (want.enabled !== got.enabled || !sameValue) bad.push(`${feature}: expected ${want.enabled}/${JSON.stringify(want.value)}, Flagsmith returned ${got.enabled}/${JSON.stringify(got.feature_state_value)}`);
      }
      results.push({ persona: persona.id, ok: bad.length === 0, detail: bad.length ? bad.join("; ") : `${checked} segment-driven feature(s) match` });
    } catch (error) {
      results.push({ persona: persona.id, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

// ---------------------------------------------------------------- command

export async function runInit(options: InitOptions): Promise<number> {
  const result = await buildMatrix(options);
  const { matrix } = result;
  for (const note of result.notes) console.log(note);

  console.log("\nPersonas (real segments, traits derived to satisfy each segment):");
  for (const p of result.personas) console.log(`  ${p.id.padEnd(20)} ${JSON.stringify(p.traits)}${p.segment ? "" : "  (matches no segment)"}`);

  const verification = await verifyPersonas(matrix.flagsmith.apiUrl, matrix.flagsmith.environmentKey, result.personas, result.segments, result.overrides).catch(() => []);
  if (verification.length) {
    console.log("\nVerification against live Flagsmith (transient identities, nothing stored):");
    for (const v of verification) console.log(`  ${v.ok ? "ok  " : "FAIL"} ${v.persona.padEnd(20)} ${v.detail}`);
    for (const v of verification) if (!v.ok) result.warnings.push(`persona "${v.persona}" did not behave as derived: ${v.detail}`);
  }

  const personaCount = matrix.dimensions.find((d) => d.kind === "persona")?.values.length ?? 0;
  const flagDims = matrix.dimensions.filter((d) => d.kind === "flag");
  const plan = generatePlan(matrix);
  const tiles = plan.slots.length;
  console.log("\nFlag dimensions (forced):");
  for (const d of flagDims) console.log(`  ${d.label} [${d.feature}]: ${d.values.map((v) => v.id + (v.control ? "*" : "")).join(", ")}`);
  const product = matrix.dimensions.map((d) => d.values.length);
  console.log(`\n${personaCount} personas x ${flagDims.length} flag dimension(s) = ${plan.totalCombinations} combinations (${product.join(" x ")}) -> ${tiles} tiles (${plan.strategy}), ${matrix.flows.length} flow(s)`);
  for (const w of result.warnings) console.warn(`warning: ${w}`);

  const out = path.resolve(options.out);
  await writeFile(out, `${JSON.stringify(matrix, null, 2)}\n`, "utf8");
  console.log(`\nWrote ${out}`);
  return 0;
}
