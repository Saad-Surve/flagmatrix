/**
 * generateMatrix(): turns what exists in a Flagsmith environment (segments, multivariate
 * flags, running experiments) into a matrix.json, with plain-English descriptions.
 */
import { parseMatrix, type Flow, type Matrix } from "@flagmatrix/contracts";
import type { EnvironmentCatalog, FlagsmithAdmin } from "./admin.js";
import { describeSegment } from "./describe.js";
import {
  derivePersonas, evaluateSegment, multivariateValues, remapExtraTiles, slugify, standardValues,
  type FlagValueOut, type Persona, type Segment, type Traits,
} from "./derive.js";

export interface GenerateOptions {
  admin: FlagsmithAdmin;
  environmentKey: string;
  /** How FlagMatrix's browsers reach the app. */
  appUrl: string;
  /** Flagsmith URL as the app's browser code sees it. Default: the admin API URL. */
  browserApiUrl?: string;
  flows: Flow[];
  /** Extra (non-multivariate) features to force. Features in running experiments are always included. */
  features?: string[];
  /** Add a 390x844 mobile tile for the riskiest combination. */
  mobile?: boolean;
  name?: string;
  /** An existing matrix whose flows/viewport/assertions/extra tiles are carried over (extra tiles are remapped). */
  sourceMatrix?: Matrix;
  /** Skip the Flagsmith round trip when the caller already has the catalog. */
  catalog?: EnvironmentCatalog;
}

export interface GenerateResult {
  matrix: Matrix;
  warnings: string[];
  notes: string[];
  catalog: EnvironmentCatalog;
}

const MOBILE_VIEWPORT = { id: "mobile", label: "Mobile", width: 390, height: 844, isMobile: true };

export async function generateMatrix(options: GenerateOptions): Promise<GenerateResult> {
  const warnings: string[] = [];
  const notes: string[] = [];
  const catalog = options.catalog ?? await options.admin.describeEnvironment(options.environmentKey);
  warnings.push(...catalog.warnings);
  const { environment } = catalog;
  notes.push(`environment "${environment.name}"${environment.projectName ? ` of project "${environment.projectName}"` : ""}`);

  const segments: Segment[] = catalog.segments.map((s) => ({ id: s.id, name: s.name, rules: s.rules }));
  const byName = new Map(catalog.segments.map((s) => [s.name, s]));
  const running = new Map(catalog.experiments.filter((e) => e.status === "running").map((e) => [e.feature, e]));

  const wanted = options.features ?? [];
  for (const name of wanted) if (!catalog.features.some((f) => f.name === name)) throw new Error(`generate.features: no feature named "${name}" in project "${environment.projectName ?? environment.projectId}".`);
  const chosen = catalog.features.filter((f) => f.type === "MULTIVARIATE" || wanted.includes(f.name) || running.has(f.name));

  const dimensions: Matrix["dimensions"] = [];
  const { personas, warnings: personaWarnings } = derivePersonas(segments);
  warnings.push(...personaWarnings);
  const personaSegments = new Map<string, string[]>();
  if (personas.length) {
    dimensions.push({
      id: "persona", kind: "persona", label: "User type",
      values: personas.map((p) => {
        const matching = segments.filter((s) => evaluateSegment(s, p.traits)).map((s) => s.name);
        personaSegments.set(p.id, matching);
        return { id: p.id, label: p.label, traits: p.traits, description: describePersona(p, byName), segments: matching };
      }),
    });
  }

  for (const feature of chosen) {
    const experiment = running.get(feature.name);
    const env = { enabled: feature.enabled, value: feature.value };
    let values: FlagValueOut[];
    if (feature.type === "MULTIVARIATE") {
      // Experiment variants come from the experiment too, in case an option was archived.
      const options_ = [...feature.variants.map((v) => ({ value: v.value as unknown })), ...(experiment?.variants ?? []).map((v) => ({ value: v.value as unknown }))];
      values = multivariateValues(env, options_);
    } else {
      values = standardValues([env, ...feature.overrides.map((o) => ({ enabled: o.enabled, value: o.value }))]);
    }
    if (values.length < 2) warnings.push(`feature "${feature.name}" has only one distinct value; it adds no combinations`);
    let id = slugify(feature.name);
    if (dimensions.some((d) => d.id === id)) id = `${id}-flag`;
    dimensions.push({
      id, kind: "flag", label: flagLabel(feature.name), feature: feature.name,
      ...(feature.description ? { description: feature.description } : {}),
      ...(experiment ? { experiment: experiment.name } : {}),
      values: values.map((v) => ({ id: v.id, label: v.label, enabled: v.enabled, ...(v.value !== undefined ? { value: v.value } : {}), ...(v.control ? { control: true } : {}) })),
    });
  }
  if (!dimensions.length) throw new Error("Nothing to test: this environment has no segments, no multivariate features and no running experiments. Name features to test under generate.features.");
  if (!dimensions.some((d) => d.kind === "flag")) warnings.push("no flag dimensions: no multivariate features or experiments found; name features under generate.features to force standard flags");

  let flows: Flow[] = options.flows;
  let extra: Pick<Partial<Matrix>, "viewport" | "assertions" | "extraTiles"> = {};
  let name = options.name;
  const source = options.sourceMatrix;
  if (source) {
    if (!flows.length) flows = source.flows;
    const remapped = remapExtraTiles(source.extraTiles, dimensions, { sourceDimensions: source.dimensions, segments });
    warnings.push(...remapped.warnings);
    extra = { viewport: source.viewport, assertions: source.assertions, extraTiles: remapped.tiles };
    name ??= source.name;
  }
  if (!flows.length) {
    flows = [{ id: "smoke", label: "Page loads", steps: [{ action: "goto", path: "/" }] }];
    notes.push("only a starter 'smoke' flow was used (the page loads). Add your own steps under flows.");
  }

  if (options.mobile) {
    const existing = extra.extraTiles ?? [];
    if (existing.some((tile) => tile.viewport.id === MOBILE_VIEWPORT.id)) notes.push("a mobile tile already exists; not adding another");
    else {
      const picks = riskiestPicks(dimensions, personaSegments);
      if (picks) {
        extra = { ...extra, extraTiles: [...existing, { viewport: MOBILE_VIEWPORT, picks }] };
        notes.push("added a mobile (390x844) tile for the riskiest combination");
      } else warnings.push("mobile tile skipped: nothing to combine (no persona or flag values)");
    }
  }

  const matrix = parseMatrix({
    version: 1,
    name: name ?? `${environment.projectName ?? environment.name} matrix`,
    app: { baseUrl: options.appUrl },
    flagsmith: { apiUrl: options.browserApiUrl ?? options.admin.baseUrl, environmentKey: options.environmentKey },
    dimensions,
    flows,
    strategy: { mode: "auto", exhaustiveMax: 6 },
    ...extra,
  });
  return { matrix, warnings, notes, catalog };
}

/** "checkout_flow" -> "Checkout flow". Whether it is in an experiment is carried by `dimension.experiment`, not the label. */
export function flagLabel(featureName: string): string {
  const words = featureName.replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1).toLowerCase() : featureName;
}

function describePersona(persona: Persona, segments: Map<string, { description?: string; plainEnglish: string }>): string {
  if (!persona.segment) return "Users who are in none of your segments";
  const segment = segments.get(persona.segment);
  if (!segment) return `Users in segment ${persona.segment}`;
  // A short segment description ("Free-plan customers in metro cities") reads best in a tile sentence;
  // a long one is documentation, so fall back to the rule in plain English.
  const short = segment.description && segment.description.length <= 60 && !/[.;]\s/.test(segment.description.trim());
  return short ? segment.description!.trim().replace(/\.$/, "") : `Users where ${segment.plainEnglish}`;
}

/** The persona in the most segments, combined with the first non-control experiment variant (else the first non-control flag value). */
function riskiestPicks(dimensions: Matrix["dimensions"], personaSegments: Map<string, string[]>): Record<string, string> | undefined {
  const picks: Record<string, string> = {};
  const persona = dimensions.find((d) => d.kind === "persona");
  if (persona) {
    const best = [...persona.values].sort((a, b) => (personaSegments.get(b.id)?.length ?? 0) - (personaSegments.get(a.id)?.length ?? 0))[0];
    if (best) picks[persona.id] = best.id;
  }
  const flags = dimensions.filter((d) => d.kind === "flag");
  const target = flags.find((d) => d.kind === "flag" && d.experiment) ?? flags.find((d) => d.values.some((v) => !("control" in v && v.control)));
  const variant = target?.values.find((v) => !("control" in v && v.control));
  if (target && variant) picks[target.id] = variant.id;
  return Object.keys(picks).length ? picks : undefined;
}

/**
 * Cross-check each generated persona against Flagsmith itself with a transient identity
 * (nothing is stored): segment-driven features must come back as the catalog predicts.
 */
export async function verifyPersonas(options: {
  apiUrl: string; environmentKey: string; matrix: Matrix; catalog: EnvironmentCatalog;
}): Promise<Array<{ persona: string; ok: boolean; detail: string }>> {
  const persona = options.matrix.dimensions.find((d) => d.kind === "persona");
  if (!persona) return [];
  const segments: Segment[] = options.catalog.segments.map((s) => ({ name: s.name, rules: s.rules }));
  const results: Array<{ persona: string; ok: boolean; detail: string }> = [];
  for (const value of persona.values) {
    const traits = (value as { traits: Traits }).traits;
    try {
      const response = await fetch(`${options.apiUrl.replace(/\/+$/, "")}/identities/`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-environment-key": options.environmentKey },
        body: JSON.stringify({
          identifier: `fm-init-${crypto.randomUUID()}`,
          transient: true, // nothing is stored
          traits: Object.entries(traits).map(([trait_key, trait_value]) => ({ trait_key, trait_value })),
        }),
      });
      if (!response.ok) { results.push({ persona: value.id, ok: false, detail: `HTTP ${response.status}` }); continue; }
      const body = (await response.json()) as { flags?: Array<{ feature: { name: string }; enabled: boolean; feature_state_value: unknown }> };
      const bad: string[] = [];
      let checked = 0;
      for (const feature of options.catalog.features) {
        if (!feature.overrides.length || feature.type === "MULTIVARIATE") continue; // MV buckets are random per identity
        const got = body.flags?.find((f) => f.feature.name === feature.name);
        if (!got) continue;
        checked++;
        const hit = feature.overrides.find((o) => { const s = segments.find((x) => x.name === o.segmentName); return s ? evaluateSegment(s, traits) : false; });
        const want = hit ? { enabled: hit.enabled, value: hit.value } : { enabled: feature.enabled, value: feature.value };
        if (want.enabled !== got.enabled || JSON.stringify(want.value ?? null) !== JSON.stringify(got.feature_state_value ?? null)) {
          bad.push(`${feature.name}: expected ${want.enabled}/${JSON.stringify(want.value)}, Flagsmith returned ${got.enabled}/${JSON.stringify(got.feature_state_value)}`);
        }
      }
      results.push({ persona: value.id, ok: bad.length === 0, detail: bad.length ? bad.join("; ") : `${checked} segment-driven feature(s) match` });
    } catch (error) {
      results.push({ persona: value.id, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
