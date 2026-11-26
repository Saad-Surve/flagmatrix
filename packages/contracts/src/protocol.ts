/**
 * How a request tells the shim which slot it belongs to, and how the shim
 * learns what each slot means. See CONTRACTS.md for the full flow.
 *
 *   runner ──PUT  /__flagmatrix/plan (Plan)──────────────▶ shim   (before a run)
 *   browser ─ x-flagmatrix-slot: slot_3 ─────────────────▶ shim   (client-side SDK calls)
 *   browser ─ cookie fm_slot=slot_3 ─▶ Crave server ─ identity fm:slot_3:<user> ─▶ shim  (SSR)
 *
 * The shim looks the slot up in the registered plan, sends the slot's traits on
 * a transient identity, applies its flag overrides, and strips experiment metadata.
 */
import { z } from "zod";
import { QuarantineStats } from "./result.js";

/** Set by the runner on every request from a slot's BrowserContext. */
export const SLOT_HEADER = "x-flagmatrix-slot";

/** Set by the runner in each BrowserContext; Crave's server reads it for SSR. */
export const SLOT_COOKIE = "fm_slot";

/** PUT a Plan here before a run; DELETE to clear it. */
export const SHIM_PLAN_PATH = "/__flagmatrix/plan";

/** GET returns ShimStats. */
export const SHIM_STATS_PATH = "/__flagmatrix/stats";

/** Liveness for the shim itself (does not proxy to Flagsmith). */
export const SHIM_HEALTH_PATH = "/__flagmatrix/health";

/**
 * Fail closed: a request that names a slot (header, cookie-derived identity, or
 * fm:<slot>:<id> identifier) the shim has no registered plan for is rejected
 * with this status and is NEVER forwarded to Flagsmith.
 */
export const UNKNOWN_SLOT_STATUS = 409;

export const ShimStats = z.object({
  /** Totals since the current plan was registered. */
  total: QuarantineStats,
  /** Per slot, attributed via SLOT_HEADER or the fm:<slot>:<id> identity. */
  perSlot: z.record(z.string(), QuarantineStats),
  /** Requests rejected under the fail-closed rule. */
  unknownSlotRejected: z.number().int().nonnegative(),
  planRegisteredAt: z.iso.datetime().nullable(),
});

export type ShimStats = z.infer<typeof ShimStats>;

export function emptyQuarantineStats(): QuarantineStats {
  return { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 0 };
}
