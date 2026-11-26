/**
 * A slot is one tile: one value picked from every dimension, plus a viewport.
 * The planner (exhaustive or pairwise) turns a Matrix into Slot[].
 */
import { z } from "zod";
import { Id, TraitValue } from "./matrix.js";

export const FlagOverride = z.object({
  enabled: z.boolean(),
  value: z.unknown().optional(),
});

export const Slot = z.object({
  /** e.g. "slot_3" — also embedded in identities as fm:<slot>:<id>. */
  id: z.string().regex(/^slot_\d+$/),
  /** e.g. "Free Metro · Express Sheet" */
  label: z.string(),
  /** dimension id -> chosen value id */
  picks: z.record(Id, Id),
  /** Merged traits from the persona dimension(s). */
  traits: z.record(z.string(), TraitValue),
  /** Flagsmith feature name -> forced state, applied by the shim. */
  flagOverrides: z.record(z.string(), FlagOverride),
  viewportId: Id,
  /** True for the all-control baseline tile. */
  baseline: z.boolean().default(false),
});

export const Plan = z.object({
  matrixName: z.string(),
  strategy: z.enum(["exhaustive", "pairwise"]),
  /** Size of the full cartesian space, before reduction. */
  totalCombinations: z.number().int().nonnegative(),
  slots: z.array(Slot).min(1),
});

export type FlagOverride = z.infer<typeof FlagOverride>;
export type Slot = z.infer<typeof Slot>;
export type Plan = z.infer<typeof Plan>;
