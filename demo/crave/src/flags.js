// Crave's Flagsmith integration (server side).
//
// Every page render evaluates flags for the current user through the official
// Flagsmith Node SDK using remote evaluation. FLAGSMITH_API_URL points at the
// FlagMatrix Safe Shim, which passes ordinary traffic straight through to
// Flagsmith. When a FlagMatrix preview tile loads the page it carries the
// `fm_slot` cookie, and Crave encodes the slot into the identity
// (`fm:<slot>:<user>`) so the shim can apply that tile's persona and forced
// flags — Crave itself knows nothing about the matrix.
import { readFileSync } from "node:fs";
import { DefaultFlag, Flagsmith } from "flagsmith-nodejs";

export const SLOT_COOKIE = "fm_slot";

export const PERSONAS = {
  free_metro: { label: "Free · Metro", traits: { plan: "free", city_tier: "metro", beta_opt_in: false } },
  pro: { label: "Pro member", traits: { plan: "pro", city_tier: "metro", beta_opt_in: false } },
  vip_beta: { label: "VIP beta", traits: { plan: "free", city_tier: "metro", beta_opt_in: true } },
  free_tier2: { label: "Free · Tier 2 city", traits: { plan: "free", city_tier: "tier2", beta_opt_in: false } },
};
export const DEFAULT_PERSONA = "free_metro";

const STANDARD_ETA = { etaMins: 38, fee: 0, label: "Standard" };

/** Reads the environment key from env, or from the seeder's output file. */
export function resolveEnvironmentKey(env = process.env) {
  if (env.FLAGSMITH_ENVIRONMENT_KEY) return env.FLAGSMITH_ENVIRONMENT_KEY;
  const seedFile = env.FLAGMATRIX_SEED_FILE;
  if (seedFile) {
    try {
      return JSON.parse(readFileSync(seedFile, "utf8")).environmentKey ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

export function encodePreviewIdentity(slotId, userId) {
  return `fm:${slotId}:${userId}`;
}

/** Fallback used by the SDK's defaultFlagHandler when Flagsmith is unreachable. */
function defaultFlagHandler(featureName) {
  const { enabled, value } = defaultFlag(featureName);
  return new DefaultFlag(value, enabled);
}

function defaultFlag(featureName) {
  const defaults = {
    checkout_flow: { enabled: true, value: "classic" },
    delivery_eta_mode: { enabled: true, value: JSON.stringify(STANDARD_ETA) },
  };
  const found = defaults[featureName] ?? { enabled: false, value: null };
  return { enabled: found.enabled, value: found.value, isDefault: true };
}

let client = null;
let clientKey = null;

function getClient(env = process.env) {
  const environmentKey = resolveEnvironmentKey(env);
  if (!environmentKey) return null;
  if (client && clientKey === environmentKey) return client;
  client = new Flagsmith({
    environmentKey,
    apiUrl: withTrailingSlash(env.FLAGSMITH_API_URL ?? "http://localhost:4001/api/v1"),
    requestTimeoutSeconds: 3,
    retries: 0,
    enableAnalytics: false,
    defaultFlagHandler,
  });
  clientKey = environmentKey;
  return client;
}

function withTrailingSlash(url) {
  return url.endsWith("/") ? url : `${url}/`;
}

/**
 * Evaluates Crave's flags for one request.
 * @returns page config used by the renderer
 */
export async function evaluateFlags({ slot, userId, personaId }) {
  const persona = PERSONAS[personaId] ?? PERSONAS[DEFAULT_PERSONA];
  const identifier = slot ? encodePreviewIdentity(slot, userId) : userId;
  const base = {
    slot,
    identifier,
    personaId: PERSONAS[personaId] ? personaId : DEFAULT_PERSONA,
    traits: persona.traits,
  };
  const sdk = getClient();
  if (!sdk) return { ...base, ...fromFlags(null), source: "fallback · Flagsmith not seeded" };
  try {
    // Preview identities are transient so no QA identity is ever stored; the
    // shim enforces this too.
    const flags = await sdk.getIdentityFlags(identifier, persona.traits, Boolean(slot));
    return { ...base, ...fromFlags(flags), source: slot ? "Flagsmith · preview tile" : "Flagsmith" };
  } catch (error) {
    console.warn("[crave] flag evaluation failed, using defaults:", error instanceof Error ? error.message : error);
    return { ...base, ...fromFlags(null), source: "fallback · Flagsmith unreachable" };
  }
}

function fromFlags(flags) {
  const read = (name) => {
    if (!flags) return defaultFlag(name);
    try {
      const flag = flags.getFlag(name);
      return { enabled: flag.enabled, value: flag.value, isDefault: flag.isDefault };
    } catch {
      return defaultFlag(name);
    }
  };
  const checkout = read("checkout_flow");
  const delivery = read("delivery_eta_mode");
  let eta = STANDARD_ETA;
  if (delivery.enabled && delivery.value != null) {
    try {
      const parsed = typeof delivery.value === "string" ? JSON.parse(delivery.value) : delivery.value;
      eta = { ...STANDARD_ETA, ...parsed };
    } catch { /* malformed JSON config keeps the standard ETA */ }
  }
  const checkoutFlow = checkout.enabled && ["classic", "express_sheet", "split_pay"].includes(String(checkout.value))
    ? String(checkout.value)
    : "classic";
  return {
    checkoutFlow,
    etaMins: Number(eta.etaMins),
    fee: Number(eta.fee),
    etaLabel: String(eta.label),
    loyaltyUpsell: read("loyalty_upsell_bar").enabled,
    surgeBanner: read("surge_fee_banner").enabled,
  };
}
