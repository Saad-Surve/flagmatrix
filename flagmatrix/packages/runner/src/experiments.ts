import type { Dimension, ExperimentImpact, FailureKind, Plan, SlotResult } from "@flagmatrix/contracts";
import { adminFetch, resolveAdminConfig, type AdminConfig } from "./credentials.js";

/** A running Flagsmith experiment, reduced to what the integrity check needs. */
export interface ExperimentDef {
  id: number;
  name: string;
  status: string;
  featureName: string;
  metricNames: string[];
  /** Every value the feature can take in the experiment, control included. */
  variants: Array<{ value: string; weight?: number }>;
}

const BLOCKING: ReadonlySet<FailureKind> = new Set(["obstructed", "not_found", "disabled", "not_visible", "timeout", "http_5xx", "navigation"]);

/**
 * Failed tile + forced value of a feature in a running experiment = users in
 * that variant can't finish the flow, so the experiment under-counts them.
 * One impact per (experiment, variant). Pure: no I/O.
 */
export function computeExperimentImpacts(
  plan: Plan,
  results: SlotResult[],
  experiments: ExperimentDef[],
  dimensions: Dimension[] = [],
): ExperimentImpact[] {
  const slots = new Map(plan.slots.map((slot) => [slot.id, slot]));
  const persona = dimensions.find((dimension) => dimension.kind === "persona");
  const impacts: ExperimentImpact[] = [];

  for (const experiment of experiments) {
    if (experiment.status !== "running") continue;
    const byVariant = new Map<string, { slotIds: string[]; personas: string[]; blocking: boolean }>();
    for (const result of results) {
      if (result.status !== "failed" || !result.failure) continue;
      const slot = slots.get(result.slotId);
      const forced = slot?.flagOverrides[experiment.featureName];
      if (!slot || !forced || forced.value === undefined || forced.value === null) continue;
      const variant = String(forced.value);
      const entry = byVariant.get(variant) ?? { slotIds: [], personas: [], blocking: false };
      entry.slotIds.push(slot.id);
      const personaId = persona ? slot.picks[persona.id] : undefined;
      const personaLabel = persona?.values.find((value) => value.id === personaId)?.label ?? slot.label;
      if (!entry.personas.includes(personaLabel)) entry.personas.push(personaLabel);
      entry.blocking ||= BLOCKING.has(result.failure.kind);
      byVariant.set(variant, entry);
    }

    for (const [variant, entry] of byVariant) {
      const weight = experiment.variants.find((candidate) => candidate.value === variant)?.weight;
      const severity = entry.blocking ? "invalidates" : "degrades";
      const metrics = experiment.metricNames.length ? joinList(experiment.metricNames) : "its metrics";
      const share = weight === undefined ? "" : ` (${formatPercent(weight)} of traffic)`;
      const message = entry.blocking
        ? `${experiment.name} is unreliable: ${variant}${share} is broken for ${who(entry.personas)}, so ${metrics} will under-count that variant.`
        : `${experiment.name} may be skewed: ${variant}${share} is degraded for ${who(entry.personas)}, which can distort ${metrics}.`;
      impacts.push({
        experimentId: experiment.id,
        experimentName: experiment.name,
        featureName: experiment.featureName,
        status: experiment.status,
        variant,
        variantLabel: variantLabel(dimensions, experiment.featureName, variant),
        ...(weight === undefined ? {} : { variantWeight: weight }),
        affectedPersonas: entry.personas,
        affectedSlotIds: entry.slotIds as ExperimentImpact["affectedSlotIds"],
        metricNames: experiment.metricNames,
        severity,
        message,
      });
    }
  }
  // Worst first, then biggest share of traffic.
  return impacts.sort((a, b) => Number(b.severity === "invalidates") - Number(a.severity === "invalidates") || (b.variantWeight ?? 0) - (a.variantWeight ?? 0));
}

function variantLabel(dimensions: Dimension[], feature: string, variant: string): string {
  for (const dimension of dimensions) {
    if (dimension.kind !== "flag" || dimension.feature !== feature) continue;
    const match = dimension.values.find((value) => value.value !== undefined && value.value !== null && String(value.value) === variant);
    if (match) return match.label;
  }
  return variant;
}

/** "Free Metro users", but not "Free Metro Users users". */
function who(personas: string[]): string {
  const list = joinList(personas);
  return /\b(users|members|customers|people|visitors|accounts)$/i.test(list) ? list : `${list} users`;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function formatPercent(value: number): string {
  return `${Number.isInteger(value) ? value : Number(value.toFixed(1))}%`;
}

/* ---------- Flagsmith admin API ---------- */

export interface ApiOption { id: number; string_value?: string | null; integer_value?: number | null; boolean_value?: boolean | null; default_percentage_allocation?: number | null }
export interface ApiExperiment {
  id: number;
  name: string;
  status: string;
  feature?: { name?: string; initial_value?: unknown; multivariate_options?: ApiOption[] };
  metrics?: Array<{ metric_name?: string }>;
  experiment_rollout?: {
    feature_state_value?: Record<string, unknown> | null;
    multivariate_feature_state_values?: Array<{ multivariate_feature_option: number; percentage_allocation: number }>;
  } | null;
}

/**
 * Running experiments for the environment, or undefined when admin
 * credentials are missing. Throws on API errors; the caller decides what to do.
 */
export async function fetchRunningExperiments(
  env: NodeJS.ProcessEnv = process.env,
  preferredKey?: string,
  admin?: AdminConfig,
): Promise<ExperimentDef[] | undefined> {
  const resolved = resolveAdminConfig(env, preferredKey, admin);
  if (!resolved.admin || !resolved.environmentKey) return undefined;
  return (await fetchExperiments(resolved.admin, resolved.environmentKey)).filter((experiment) => experiment.status === "running");
}

/**
 * Every experiment in the environment. Running ones are enriched from the detail
 * resource (the list serializer only has option defaults; the live split is on the detail).
 */
export async function fetchExperiments(admin: AdminConfig, environmentKey: string): Promise<ExperimentDef[]> {
  const base = `${admin.apiUrl.replace(/\/+$/, "")}/environments/${encodeURIComponent(environmentKey)}/experiments/`;
  const get = async (url: URL): Promise<unknown> => {
    const response = await adminFetch(admin, url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`Flagsmith experiments returned HTTP ${response.status}`);
    return response.json();
  };

  const first = new URL(base);
  const listed: ApiExperiment[] = [];
  const visited = new Set<string>();
  for (let page: URL | null = first; page; ) {
    if (page.origin !== first.origin || visited.has(page.href) || visited.size >= 20) throw new Error("Invalid Flagsmith experiments pagination link");
    visited.add(page.href);
    const body = await get(page) as { results?: ApiExperiment[]; next?: string | null } | ApiExperiment[];
    const results = Array.isArray(body) ? body : body.results;
    if (!Array.isArray(results)) throw new Error("Invalid Flagsmith experiments response");
    listed.push(...results);
    const next: string | null | undefined = Array.isArray(body) ? null : body.next;
    page = next ? new URL(next, page) : null;
  }

  const experiments: ExperimentDef[] = [];
  for (const item of listed) {
    let detail = item;
    if (item.status === "running") {
      try {
        detail = { ...item, ...(await get(new URL(`${item.id}/`, base)) as ApiExperiment) };
      } catch (error) {
        console.warn(`Flagsmith experiment ${item.id} detail unavailable`, error);
      }
    }
    const def = toExperimentDef(detail);
    if (def) experiments.push(def);
  }
  return experiments;
}

/** Flagsmith's typed value object ({type, string_value, ...}) or a bare {value}. */
function rolloutValue(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const r = raw as Record<string, unknown>;
  if ("value" in r) return r.value;
  if (r.type === "integer" || r.type === "int") return r.integer_value;
  if (r.type === "boolean" || r.type === "bool") return r.boolean_value;
  return r.string_value ?? r.integer_value ?? r.boolean_value;
}

export function toExperimentDef(experiment: ApiExperiment): ExperimentDef | undefined {
  const featureName = experiment.feature?.name;
  if (!featureName) return undefined;
  const rollout = experiment.experiment_rollout?.multivariate_feature_state_values;
  const options = experiment.feature?.multivariate_options ?? [];
  const optionWeight = (option: ApiOption): number | undefined =>
    rollout ? rollout.find((entry) => entry.multivariate_feature_option === option.id)?.percentage_allocation ?? 0
      : option.default_percentage_allocation ?? undefined;
  const weights = options.map(optionWeight);
  const known = weights.every((weight) => weight !== undefined) && (rollout !== undefined || weights.some((weight) => (weight ?? 0) > 0));
  const variants: ExperimentDef["variants"] = options.map((option, index) => ({
    value: String(option.string_value ?? option.integer_value ?? option.boolean_value ?? ""),
    ...(known ? { weight: weights[index]! } : {}),
  }));
  const controlRaw = rolloutValue(experiment.experiment_rollout?.feature_state_value) ?? experiment.feature?.initial_value;
  if (controlRaw !== undefined && controlRaw !== null) {
    const used = weights.reduce<number>((total, weight) => total + (weight ?? 0), 0);
    variants.unshift({ value: String(controlRaw), ...(known ? { weight: Math.max(0, 100 - used) } : {}) });
  }
  return {
    id: experiment.id,
    name: experiment.name,
    status: experiment.status,
    featureName,
    metricNames: (experiment.metrics ?? []).map((metric) => metric.metric_name).filter((name): name is string => !!name),
    variants,
  };
}
