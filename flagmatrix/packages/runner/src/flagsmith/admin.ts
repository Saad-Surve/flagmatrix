/**
 * Thin Flagsmith admin REST client: paginates, and turns failures into readable errors.
 * `describeEnvironment()` assembles everything FlagMatrix needs to know about one
 * environment (features, segments in plain English, experiments).
 */
import { adminFetch, type AuthScheme } from "../credentials.js";
import { fetchExperiments } from "../experiments.js";
import { describeSegment } from "./describe.js";
import type { Rule } from "./derive.js";

export interface Org { id: number; name: string }
export interface Project { id: number; name: string; organisation: number }
export interface EnvironmentSummary { id: number; name: string; apiKey: string; projectId: number }
export interface EnvironmentRef extends EnvironmentSummary { projectName?: string }

export type FeatureScalar = string | number | boolean | null;

export interface SegmentOverride {
  segmentId: number;
  segmentName: string;
  priority: number;
  enabled: boolean;
  value: FeatureScalar;
}

export interface CatalogFeature {
  id: number;
  name: string;
  description?: string;
  type: "STANDARD" | "MULTIVARIATE";
  /** Environment-level state (what everyone gets unless a segment override applies). */
  enabled: boolean;
  value: FeatureScalar;
  /** Multivariate options with their default weight. */
  variants: Array<{ value: FeatureScalar; weight: number }>;
  tags?: string[];
  /** Segment overrides in this environment, highest priority (lowest number) first. */
  overrides: SegmentOverride[];
}

export interface CatalogSegment {
  id: number;
  name: string;
  description?: string;
  rules: Rule[];
  /** "plan is free and city tier is metro" */
  plainEnglish: string;
  /** Feature name -> priority of this segment's override on it (lower wins). */
  priorityByFeature: Record<string, number>;
}

export interface CatalogExperiment {
  id: number;
  name: string;
  feature: string;
  status: string;
  /** Control first. `weight` is the traffic share in percent when Flagsmith reports it. */
  variants: Array<{ value: string; label: string; weight?: number }>;
  metrics: string[];
}

export interface EnvironmentCatalog {
  environment: EnvironmentRef;
  features: CatalogFeature[];
  segments: CatalogSegment[];
  experiments: CatalogExperiment[];
  /** Non-fatal problems while reading (e.g. experiments unavailable on this Flagsmith plan). */
  warnings: string[];
}

export type AdminCheck =
  | { ok: true; organisations: Org[] }
  | { ok: false; reason: "unreachable" | "unauthorized" | "error"; message: string };

export class FlagsmithAdminError extends Error {
  constructor(message: string, readonly reason: "unreachable" | "unauthorized" | "error", readonly status?: number) {
    super(message);
    this.name = "FlagsmithAdminError";
  }
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class FlagsmithAdmin {
  private readonly apiUrl: URL;
  private readonly token: string;
  private readonly authScheme?: AuthScheme;

  constructor(options: { apiUrl: string; token: string; authScheme?: AuthScheme }) {
    this.authScheme = options.authScheme;
    this.apiUrl = new URL(options.apiUrl.replace(/\/+$/, "") + "/");
    this.token = options.token;
  }

  get baseUrl(): string {
    return this.apiUrl.href.replace(/\/+$/, "");
  }

  async check(): Promise<AdminCheck> {
    try {
      return { ok: true, organisations: await this.listOrganisations() };
    } catch (error) {
      if (error instanceof FlagsmithAdminError) return { ok: false, reason: error.reason, message: error.message };
      return { ok: false, reason: "error", message: error instanceof Error ? error.message : String(error) };
    }
  }

  async listOrganisations(): Promise<Org[]> {
    return (await this.list("organisations/")).map((o) => ({ id: Number(o.id), name: String(o.name) }));
  }

  async listProjects(orgId?: number): Promise<Project[]> {
    const rows = await this.list(orgId === undefined ? "projects/" : `projects/?organisation=${orgId}`);
    return rows.map((p) => ({ id: Number(p.id), name: String(p.name), organisation: Number(p.organisation) }));
  }

  async listEnvironments(projectId: number): Promise<EnvironmentSummary[]> {
    const rows = await this.list(`environments/?project=${projectId}`);
    return rows.map(toEnvironment);
  }

  /** Resolves a project/environment name, numeric id or client key to a concrete environment. */
  async resolveEnvironment(ref: { project?: string | number; environment?: string | number; environmentKey?: string }): Promise<EnvironmentRef> {
    const key = ref.environmentKey?.trim();
    if (key) return this.environmentByKey(key);

    const projects = await this.listProjects();
    let project: Project | undefined;
    if (ref.project !== undefined && String(ref.project).trim() !== "") {
      project = pick(projects, String(ref.project), (p) => [String(p.id), p.name], "project", (p) => `${p.name} (id ${p.id})`);
    } else if (typeof ref.environment === "string" && !/^\d+$/.test(ref.environment) && projects.length !== 1) {
      // No project given: the environment may itself be a client-side key.
      try { return await this.environmentByKey(ref.environment); } catch { /* fall through to the clearer message */ }
    }
    if (!project) {
      if (projects.length === 1 && (ref.project === undefined || String(ref.project).trim() === "")) project = projects[0]!;
      else if (projects.length === 0) throw new FlagsmithAdminError("This Flagsmith token can see no projects. Create a project in Flagsmith first, or use a token for the right organisation.", "error");
      else throw new FlagsmithAdminError(`Which project? Set flagsmith.project to one of: ${projects.map((p) => p.name).join(", ")}.`, "error");
    }
    const environments = await this.listEnvironments(project.id);
    let environment: EnvironmentSummary | undefined;
    if (ref.environment !== undefined && String(ref.environment).trim() !== "") {
      environment = pick(environments, String(ref.environment), (e) => [String(e.id), e.name, e.apiKey], `environment in project "${project.name}"`, (e) => e.name);
    } else if (environments.length === 1) environment = environments[0]!;
    else throw new FlagsmithAdminError(`Which environment? Project "${project.name}" has: ${environments.map((e) => e.name).join(", ") || "none"}.`, "error");
    return { ...environment, projectName: project.name };
  }

  async describeEnvironment(environmentKey: string): Promise<EnvironmentCatalog> {
    const environment = await this.environmentByKey(environmentKey);
    const warnings: string[] = [];
    const [features, states, segments] = await Promise.all([
      this.list(`projects/${environment.projectId}/features/`),
      this.list(`features/featurestates/?environment=${environment.id}`),
      this.list(`projects/${environment.projectId}/segments/`),
    ]);
    // Flagsmith requires `feature` on this endpoint, so ask once per feature.
    const featureSegments = (await Promise.all(features.map((f) =>
      this.list(`features/feature-segments/?environment=${environment.id}&feature=${f.id}`)
        .then((rows): Json[] => rows.map((row) => ({ ...row, feature: row.feature ?? f.id })))))).flat();

    const live = states.filter((s) => !s.deleted_at && !s.identity);
    const latest = (rows: Json[]): Json | undefined => [...rows].sort((a, b) => (b.version ?? 0) - (a.version ?? 0))[0];
    const featureById = new Map(features.map((f) => [Number(f.id), f]));

    const catalogFeatures: CatalogFeature[] = features.map((f) => {
      const base = latest(live.filter((s) => Number(s.feature) === Number(f.id) && !s.feature_segment));
      const overrides: SegmentOverride[] = featureSegments
        .filter((fs) => Number(fs.feature) === Number(f.id))
        .flatMap((fs) => {
          const state = latest(live.filter((s) => s.feature_segment === fs.id));
          if (!state) return [];
          const segmentId = Number(typeof fs.segment === "object" && fs.segment ? fs.segment.id : fs.segment);
          const segmentName = String(fs.segment_name ?? segments.find((s) => Number(s.id) === segmentId)?.name ?? segmentId);
          return [{ segmentId, segmentName, priority: Number(fs.priority ?? 0), enabled: Boolean(state.enabled), value: toScalar(unwrapStateValue(state.feature_state_value)) }];
        })
        .sort((a, b) => a.priority - b.priority);
      const description = typeof f.description === "string" && f.description.trim() ? f.description.trim() : undefined;
      return {
        id: Number(f.id),
        name: String(f.name),
        ...(description ? { description } : {}),
        type: f.type === "MULTIVARIATE" ? "MULTIVARIATE" : "STANDARD",
        enabled: base ? Boolean(base.enabled) : Boolean(f.default_enabled),
        value: toScalar((base && unwrapStateValue(base.feature_state_value)) ?? f.initial_value ?? null),
        variants: ((f.multivariate_options ?? []) as Json[]).map((o) => ({
          value: toScalar(o.type === "int" ? o.integer_value : o.type === "bool" ? o.boolean_value : o.string_value),
          weight: Number(o.default_percentage_allocation ?? 0),
        })),
        overrides,
      };
    });

    const catalogSegments: CatalogSegment[] = segments
      .filter((s) => !s.feature) // feature-specific/system segments
      .map((s) => {
        const priorityByFeature: Record<string, number> = {};
        for (const fs of featureSegments) {
          const segmentId = Number(typeof fs.segment === "object" && fs.segment ? fs.segment.id : fs.segment);
          const feature = featureById.get(Number(fs.feature));
          if (segmentId === Number(s.id) && feature) priorityByFeature[String(feature.name)] = Number(fs.priority ?? 0);
        }
        const rules = (s.rules ?? []) as Rule[];
        const description = typeof s.description === "string" && s.description.trim() ? s.description.trim() : undefined;
        return { id: Number(s.id), name: String(s.name), ...(description ? { description } : {}), rules, plainEnglish: describeSegment(rules), priorityByFeature };
      });

    let experiments: CatalogExperiment[] = [];
    try {
      experiments = (await fetchExperiments({ apiUrl: this.baseUrl, token: this.token, authScheme: this.authScheme }, environment.apiKey)).map((e) => ({
        id: e.id,
        name: e.name,
        feature: e.featureName,
        status: e.status,
        variants: e.variants.map((v) => ({ value: v.value, label: v.value, ...(v.weight !== undefined ? { weight: v.weight } : {}) })),
        metrics: e.metricNames,
      }));
    } catch (error) {
      warnings.push(`Experiments could not be read (${error instanceof Error ? error.message : String(error)}); experiment features will not be marked.`);
    }
    return { environment, features: catalogFeatures, segments: catalogSegments, experiments, warnings };
  }

  // ---------------------------------------------------------------- http

  private async environmentByKey(key: string): Promise<EnvironmentRef> {
    const env = await this.get(`environments/${encodeURIComponent(key)}/`);
    let projectName: string | undefined;
    try {
      projectName = String((await this.get(`projects/${env.project}/`)).name);
    } catch { /* the project name is only a nicety */ }
    return { ...toEnvironment(env), ...(projectName ? { projectName } : {}) };
  }

  private async request(url: URL): Promise<unknown> {
    let response: Response;
    try {
      response = await adminFetch({ token: this.token, authScheme: this.authScheme }, url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : String(error);
      throw new FlagsmithAdminError(`Could not reach Flagsmith at ${this.baseUrl}: ${cause}`, "unreachable");
    }
    const text = await response.text();
    if (response.status === 401 || response.status === 403) {
      throw new FlagsmithAdminError(`Flagsmith rejected the admin token (HTTP ${response.status}). Create a token under Account > Keys and set FLAGSMITH_ADMIN_TOKEN.`, "unauthorized", response.status);
    }
    if (!response.ok) {
      throw new FlagsmithAdminError(`Flagsmith returned HTTP ${response.status} for ${url.pathname}${url.search}: ${text.slice(0, 200)}`, "error", response.status);
    }
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      throw new FlagsmithAdminError(`Flagsmith at ${this.baseUrl} did not return JSON for ${url.pathname}. Is this the API URL (it usually ends in /api/v1)?`, "error", response.status);
    }
  }

  private async get(route: string): Promise<Json> {
    return (await this.request(new URL(route, this.apiUrl))) as Json;
  }

  private async list(route: string): Promise<Json[]> {
    const first = new URL(route, this.apiUrl);
    if (!first.searchParams.has("page_size")) first.searchParams.set("page_size", "100");
    const out: Json[] = [];
    const seen = new Set<string>();
    for (let page: URL | null = first; page; ) {
      if (seen.has(page.href) || seen.size >= 200) throw new FlagsmithAdminError(`Flagsmith pagination loop on ${route}`, "error");
      seen.add(page.href);
      const body = await this.request(page);
      if (Array.isArray(body)) return [...out, ...(body as Json[])];
      const data = body as { results?: Json[]; next?: string | null } | null;
      if (!data || !Array.isArray(data.results)) throw new FlagsmithAdminError(`Unexpected response from Flagsmith for ${route}`, "error");
      out.push(...data.results);
      // Re-anchor on the configured origin: `next` carries whatever host Flagsmith saw, and the token must only go where the user pointed us.
      page = data.next ? new URL(new URL(data.next, page).pathname + new URL(data.next, page).search, this.apiUrl.origin) : null;
    }
    return out;
  }
}

function toEnvironment(row: Json): EnvironmentSummary {
  return { id: Number(row.id), name: String(row.name), apiKey: String(row.api_key), projectId: Number(row.project) };
}

function pick<T>(items: T[], wanted: string, keys: (item: T) => string[], what: string, show: (item: T) => string): T {
  const needle = wanted.trim().toLowerCase();
  const exact = items.filter((item) => keys(item).some((key) => key === wanted.trim()));
  const loose = exact.length ? exact : items.filter((item) => keys(item).some((key) => key.toLowerCase() === needle));
  if (loose.length === 1) return loose[0]!;
  const list = items.map(show).join(", ") || "none";
  if (loose.length > 1) throw new FlagsmithAdminError(`More than one ${what} matches "${wanted}" (${loose.map(show).join(", ")}). Use the numeric id.`, "error");
  throw new FlagsmithAdminError(`No ${what} matches "${wanted}". Available: ${list}.`, "error");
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

function toScalar(value: unknown): FeatureScalar {
  return value === null || value === undefined ? null : typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : JSON.stringify(value);
}
