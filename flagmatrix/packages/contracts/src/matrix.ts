/**
 * matrix.json — the user-authored description of what to test.
 *
 * Forcing model:
 *  - The single "persona" dimension supplies real traits. The shim sends them to
 *    Flagsmith on a transient identity, so SEGMENT evaluation stays real
 *    (that is where the Free Metro upsell-bar bug comes from).
 *  - Each "flag" dimension forces a feature's enabled/value. The shim rewrites
 *    that feature in the Flagsmith response and strips experiment metadata,
 *    so the forced variant never counts as an exposure.
 *  - Features not named in any dimension are evaluated by Flagsmith as normal.
 */
import { z } from "zod";

export const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "lowercase letters, digits, _ or -");

export const TraitValue = z.union([z.string(), z.number(), z.boolean()]);

/**
 * What Flagsmith stores as a feature state value. JSON remote config
 * (e.g. delivery_eta_mode) is passed as a JSON string, exactly as Flagsmith stores it.
 */
export const FeatureValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const PersonaValue = z.object({
  id: Id,
  label: z.string(),
  traits: z.record(z.string(), TraitValue),
  /** Plain-English description shown in the Studio, e.g. "Free plan users in metro cities". */
  description: z.string().optional(),
  /** Flagsmith segment names these traits fall into (informational; Flagsmith decides at run time). */
  segments: z.array(z.string()).optional(),
});

export const FlagValue = z.object({
  id: Id,
  label: z.string(),
  enabled: z.boolean().default(true),
  /** Omit to keep Flagsmith's own value and only force `enabled`. */
  value: FeatureValue.optional(),
  /** Marks this value as the control used in the all-control baseline tile. */
  control: z.boolean().optional(),
  /** Plain-English description shown in the Studio. */
  description: z.string().optional(),
});

export const PersonaDimension = z.object({
  id: Id,
  kind: z.literal("persona"),
  label: z.string(),
  values: z.array(PersonaValue).min(1),
  description: z.string().optional(),
});

export const FlagDimension = z.object({
  id: Id,
  kind: z.literal("flag"),
  label: z.string(),
  /** Flagsmith feature name. */
  feature: z.string().min(1),
  values: z.array(FlagValue).min(1),
  /** Plain-English description, e.g. the Flagsmith feature description. */
  description: z.string().optional(),
  /** Name of the running Flagsmith experiment on this feature, if any (informational). */
  experiment: z.string().optional(),
});

export const Dimension = z.discriminatedUnion("kind", [PersonaDimension, FlagDimension]);

/** Stable target: data-testid, then #id, then a CSS selector. */
export const Target = z.union([
  z.object({ testId: z.string() }),
  z.object({ id: z.string() }),
  z.object({ css: z.string() }),
]);

export const Step = z.discriminatedUnion("action", [
  z.object({ action: z.literal("goto"), path: z.string() }),
  z.object({ action: z.literal("click"), target: Target, label: z.string().optional() }),
  z.object({ action: z.literal("fill"), target: Target, text: z.string(), label: z.string().optional() }),
  z.object({ action: z.literal("expectVisible"), target: Target, label: z.string().optional() }),
  z.object({ action: z.literal("expectText"), target: Target, text: z.string(), label: z.string().optional() }),
]);

export const Flow = z.object({
  id: Id,
  label: z.string(),
  /** Plain-English description, e.g. "A new customer orders one dish". */
  description: z.string().optional(),
  steps: z.array(Step).min(1),
});

export const Viewport = z.object({
  id: Id,
  label: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  isMobile: z.boolean().default(false),
});

/**
 * An extra tile outside the planned grid, e.g. "the baseline again on mobile".
 * Extra tiles never take part in exhaustive/pairwise maths.
 */
export const ExtraTile = z.object({
  viewport: Viewport,
  /** "baseline" = the all-control tile; otherwise dimension id -> value id. */
  picks: z.union([z.literal("baseline"), z.record(Id, Id)]),
});

export const Strategy = z.object({
  /** auto = exhaustive up to exhaustiveMax combinations, otherwise pairwise. */
  mode: z.enum(["auto", "exhaustive", "pairwise"]).default("auto"),
  exhaustiveMax: z.number().int().positive().default(6),
});

export const Assertions = z.object({
  failOnHttp5xx: z.boolean().default(true),
  failOnConsoleError: z.boolean().default(false),
  stepTimeoutMs: z.number().int().positive().default(5000),
});

const DEFAULT_VIEWPORT = { id: "desktop", label: "Desktop", width: 1280, height: 800, isMobile: false };

export const Matrix = z
  .object({
    version: z.literal(1),
    name: z.string(),
    app: z.object({
      /** Where the runner's browsers load the app. */
      baseUrl: z.url(),
    }),
    flagsmith: z.object({
      /** Real Flagsmith API the shim forwards to, e.g. http://flagsmith:8000/api/v1 */
      apiUrl: z.url(),
      /** Client-side environment key (public by design). */
      environmentKey: z.string().min(1),
    }),
    dimensions: z.array(Dimension).min(1),
    /** Viewport used by every planned tile. */
    viewport: Viewport.default(DEFAULT_VIEWPORT),
    extraTiles: z.array(ExtraTile).default([]),
    flows: z.array(Flow).min(1),
    strategy: Strategy.default({ mode: "auto", exhaustiveMax: 6 }),
    assertions: Assertions.default({ failOnHttp5xx: true, failOnConsoleError: false, stepTimeoutMs: 5000 }),
  })
  .superRefine((m, ctx) => {
    const personas = m.dimensions.filter((d) => d.kind === "persona");
    if (personas.length > 1) {
      ctx.addIssue({ code: "custom", path: ["dimensions"], message: "v1 allows at most one persona dimension" });
    }

    const dimIds = new Set<string>();
    const features = new Set<string>();
    m.dimensions.forEach((d, i) => {
      if (dimIds.has(d.id)) ctx.addIssue({ code: "custom", path: ["dimensions", i, "id"], message: `duplicate dimension id "${d.id}"` });
      dimIds.add(d.id);
      if (d.kind === "flag") {
        if (features.has(d.feature)) ctx.addIssue({ code: "custom", path: ["dimensions", i, "feature"], message: `feature "${d.feature}" used by two dimensions` });
        features.add(d.feature);
      }
      const valueIds = new Set<string>();
      d.values.forEach((v, j) => {
        if (valueIds.has(v.id)) ctx.addIssue({ code: "custom", path: ["dimensions", i, "values", j, "id"], message: `duplicate value id "${v.id}"` });
        valueIds.add(v.id);
      });
    });

    m.extraTiles.forEach((t, i) => {
      if (t.picks === "baseline") return;
      for (const [dimId, valueId] of Object.entries(t.picks)) {
        const dim = m.dimensions.find((d) => d.id === dimId);
        if (!dim) ctx.addIssue({ code: "custom", path: ["extraTiles", i, "picks", dimId], message: `unknown dimension "${dimId}"` });
        else if (!dim.values.some((v) => v.id === valueId))
          ctx.addIssue({ code: "custom", path: ["extraTiles", i, "picks", dimId], message: `unknown value "${valueId}" for "${dimId}"` });
      }
    });
  });

export type TraitValue = z.infer<typeof TraitValue>;
export type FeatureValue = z.infer<typeof FeatureValue>;
export type PersonaValue = z.infer<typeof PersonaValue>;
export type FlagValue = z.infer<typeof FlagValue>;
export type Dimension = z.infer<typeof Dimension>;
export type Target = z.infer<typeof Target>;
export type Step = z.infer<typeof Step>;
export type Flow = z.infer<typeof Flow>;
export type Viewport = z.infer<typeof Viewport>;
export type ExtraTile = z.infer<typeof ExtraTile>;
export type Strategy = z.infer<typeof Strategy>;
export type Matrix = z.infer<typeof Matrix>;

export function parseMatrix(input: unknown): Matrix {
  return Matrix.parse(input);
}
