/**
 * A slot is one tile: one value picked from every dimension, plus a viewport.
 * The planner (exhaustive or pairwise) turns a Matrix into a Plan; the runner
 * registers that Plan with the shim (PUT /__flagmatrix/plan) before running.
 */
import { z } from "zod";
import { FeatureValue, Id, TraitValue, Viewport } from "./matrix.js";

export const SlotId = z.string().regex(/^slot_\d+$/, 'slot ids look like "slot_3"');

export const FlagOverride = z.object({
  enabled: z.boolean(),
  /** Omitted = keep Flagsmith's value, only force `enabled`. */
  value: FeatureValue.optional(),
});

export const Slot = z.object({
  id: SlotId,
  /** e.g. "Free Metro · Express Sheet" */
  label: z.string(),
  /** dimension id -> chosen value id */
  picks: z.record(Id, Id),
  /** Traits from the persona dimension ({} if the matrix has none). */
  traits: z.record(z.string(), TraitValue),
  /** Flagsmith feature name -> forced state, applied by the shim. */
  flagOverrides: z.record(z.string(), FlagOverride),
  viewport: Viewport,
  /** True for the all-control baseline tile. */
  baseline: z.boolean().default(false),
  /** True for tiles from matrix.extraTiles (not part of the planned grid). */
  extra: z.boolean().default(false),
});

export const Plan = z
  .object({
    runId: z.string().min(1),
    matrixName: z.string(),
    strategy: z.enum(["exhaustive", "pairwise"]),
    /** Size of the full cartesian space, before reduction. */
    totalCombinations: z.number().int().positive(),
    slots: z.array(Slot).min(1),
  })
  .superRefine((p, ctx) => {
    const seen = new Set<string>();
    p.slots.forEach((s, i) => {
      if (seen.has(s.id)) ctx.addIssue({ code: "custom", path: ["slots", i, "id"], message: `duplicate slot id "${s.id}"` });
      seen.add(s.id);
    });
  });

export type FlagOverride = z.infer<typeof FlagOverride>;
export type Slot = z.infer<typeof Slot>;
export type Plan = z.infer<typeof Plan>;
