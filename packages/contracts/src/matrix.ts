/**
 * matrix.json — the user-authored description of what to test.
 *
 * Forcing model (decided in Phase 0):
 *  - A "persona" dimension supplies real traits. The shim sends them to
 *    Flagsmith on a transient identity, so SEGMENT evaluation stays real
 *    (that is where the Free Metro upsell-bar bug comes from).
 *  - A "flag" dimension forces a feature's enabled/value. The shim rewrites
 *    that feature in the Flagsmith response and strips experiment metadata,
 *    so the forced variant never counts as an exposure.
 */
import { z } from "zod";

export const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "lowercase letters, digits, _ or -");

export const TraitValue = z.union([z.string(), z.number(), z.boolean()]);

export const PersonaValue = z.object({
  id: Id,
  label: z.string(),
  traits: z.record(z.string(), TraitValue),
});

export const FlagValue = z.object({
  id: Id,
  label: z.string(),
  enabled: z.boolean().default(true),
  /** Multivariate string, number, or JSON remote config. Omit to keep Flagsmith's value. */
  value: z.unknown().optional(),
  /** Marks this value as the control used in the all-control baseline tile. */
  control: z.boolean().optional(),
});

export const PersonaDimension = z.object({
  id: Id,
  kind: z.literal("persona"),
  label: z.string(),
  values: z.array(PersonaValue).min(1),
});

export const FlagDimension = z.object({
  id: Id,
  kind: z.literal("flag"),
  label: z.string(),
  /** Flagsmith feature name. */
  feature: z.string(),
  values: z.array(FlagValue).min(1),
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
  steps: z.array(Step).min(1),
});

export const Viewport = z.object({
  id: Id,
  label: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  isMobile: z.boolean().default(false),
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

export const Matrix = z.object({
  version: z.literal(1),
  name: z.string(),
  app: z.object({
    /** Where the runner's browsers load the app. */
    baseUrl: z.url(),
  }),
  flagsmith: z.object({
    /** Real Flagsmith API the shim forwards to, e.g. http://flagsmith:8000/api/v1 */
    apiUrl: z.url(),
    environmentKey: z.string().min(1),
  }),
  dimensions: z.array(Dimension).min(1),
  viewports: z.array(Viewport).min(1),
  flows: z.array(Flow).min(1),
  strategy: Strategy.default({ mode: "auto", exhaustiveMax: 6 }),
  assertions: Assertions.default({ failOnHttp5xx: true, failOnConsoleError: false, stepTimeoutMs: 5000 }),
});

export type TraitValue = z.infer<typeof TraitValue>;
export type PersonaValue = z.infer<typeof PersonaValue>;
export type FlagValue = z.infer<typeof FlagValue>;
export type Dimension = z.infer<typeof Dimension>;
export type Target = z.infer<typeof Target>;
export type Step = z.infer<typeof Step>;
export type Flow = z.infer<typeof Flow>;
export type Viewport = z.infer<typeof Viewport>;
export type Strategy = z.infer<typeof Strategy>;
export type Matrix = z.infer<typeof Matrix>;

export function parseMatrix(input: unknown): Matrix {
  return Matrix.parse(input);
}
