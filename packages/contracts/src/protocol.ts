/**
 * How a request tells the shim which slot it belongs to, and how the shim
 * learns what each slot means. See CONTRACTS.md §4 for the full flow.
 *
 *   runner ──PUT  /__flagmatrix/plan (Plan)──────────────▶ shim   (before a run; resets stats)
 *   Crave   ──GET  /__flagmatrix/plan────────────────────▶ shim   (SSR fallback config for fm_slot)
 *   browser ─ x-flagmatrix-slot: slot_3 ─────────────────▶ shim   (added by context.route, shim origin only)
 *   browser ─ cookie fm_slot=slot_3 ─▶ Crave server ─ identity fm:slot_3:<user> ─▶ shim  (SSR)
 *
 * The shim looks the slot up in the registered plan, sends the slot's traits on
 * a transient identity (always upstream POST /identities/), applies its flag
 * overrides, and strips experiment metadata.
 */
import { z } from "zod";
import type { TraitValue } from "./matrix.js";
import { QuarantineStats } from "./result.js";

// --- Where the shim lives ---------------------------------------------------

/** Env var read by runner, CLI and Studio to find the shim. */
export const SHIM_URL_ENV = "FLAGMATRIX_SHIM_URL";
/** CLI flag that overrides SHIM_URL_ENV. */
export const SHIM_URL_FLAG = "--shim-url";
export const DEFAULT_SHIM_URL = "http://localhost:4000";

export function resolveShimUrl(
  flagValue?: string,
  env: Record<string, string | undefined> = globalThis.process?.env ?? {},
): string {
  return (flagValue ?? env[SHIM_URL_ENV] ?? DEFAULT_SHIM_URL).replace(/\/+$/, "");
}

// --- Slot identification ----------------------------------------------------

/**
 * Names the slot on client-side SDK calls. The runner adds it ONLY to requests
 * for the shim's origin, via context.route() — never extraHTTPHeaders, which
 * would send it to third-party fonts/CDNs and break their CORS preflights.
 */
export const SLOT_HEADER = "x-flagmatrix-slot";

/** Set by the runner in each BrowserContext; Crave's server reads it for SSR. */
export const SLOT_COOKIE = "fm_slot";

/**
 * Minimum headers the shim allows in CORS preflights. The shim should reflect
 * Access-Control-Request-Headers, so SDK headers not listed here still work.
 */
export const CORS_ALLOW_HEADERS = ["content-type", "x-environment-key", SLOT_HEADER] as const;

// --- Shim control endpoints -------------------------------------------------

/**
 * PUT a Plan here before a run; GET to read it for server-side preview config;
 * DELETE to clear it. The shim holds exactly ONE active plan: a PUT replaces
 * the previous plan and resets ShimStats to zero. The runner's single-flight
 * queue keeps runs from overlapping.
 */
export const SHIM_PLAN_PATH = "/__flagmatrix/plan";

/** GET returns ShimStats for the active plan. */
export const SHIM_STATS_PATH = "/__flagmatrix/stats";

/** Liveness for the shim itself (does not proxy to Flagsmith). */
export const SHIM_HEALTH_PATH = "/__flagmatrix/health";

/**
 * Fail closed: a request that names a slot (header or fm:<slot>:<id>
 * identifier) not in the active plan is rejected with this status and is
 * NEVER forwarded to Flagsmith.
 */
export const UNKNOWN_SLOT_STATUS = 409;

// --- Event quarantine -------------------------------------------------------

/**
 * Event/analytics endpoints the shim drops and counts. The runner also
 * re-routes any browser request matching these on ANOTHER origin (e.g.
 * events.api.flagsmith.com) to the shim, so they are counted — not silently
 * dropped in the browser where eventBatchesBlocked would never see them.
 */
export const EVENT_PATH_PATTERNS = [/\/v1\/events\/?(\?|$)/, /\/analytics\/flags\/?(\?|$)/] as const;

export function isEventRequestPath(pathAndQuery: string): boolean {
  return EVENT_PATH_PATTERNS.some((re) => re.test(pathAndQuery));
}

// --- Traits -----------------------------------------------------------------

/** Flagsmith's wire format for traits on POST /identities/. */
export interface FlagsmithTrait {
  trait_key: string;
  trait_value: TraitValue;
}

/**
 * Traits the shim sends upstream: the app's own traits, overlaid by the slot's
 * persona traits (the slot wins on conflicts).
 */
export function mergeTraits(
  appTraits: FlagsmithTrait[] | undefined,
  slotTraits: Record<string, TraitValue>,
): FlagsmithTrait[] {
  const merged = new Map<string, TraitValue>();
  for (const t of appTraits ?? []) merged.set(t.trait_key, t.trait_value);
  for (const [k, v] of Object.entries(slotTraits)) merged.set(k, v);
  return [...merged].map(([trait_key, trait_value]) => ({ trait_key, trait_value }));
}

// --- Stats ------------------------------------------------------------------

export const ShimStats = z.object({
  /** runId of the active plan; null when no plan is registered. */
  runId: z.string().nullable(),
  /** Totals since the active plan was registered. */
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
