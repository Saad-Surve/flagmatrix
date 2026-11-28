// Crave's server-side Flagsmith integration (flagsmith-nodejs, remote evaluation).
//
// FLAGSMITH_API_URL points at the FlagMatrix Safe Shim, which passes ordinary traffic
// straight through to Flagsmith. When a FlagMatrix preview tile loads a page it carries the
// `fm_slot` cookie; Crave encodes the slot into the identity (`fm:<slot>:<user>`) so the
// shim can apply that tile's persona and forced flags. Crave knows nothing else about it.
import { readFileSync } from "node:fs";
import { DefaultFlag, Flagsmith } from "flagsmith-nodejs";

export const SLOT_COOKIE = "fm_slot";

// Demo-only: a persona switcher so a person (or a screen recording) can be any user type.
export const PERSONAS = {
  free_metro: { label: "Free · Metro", traits: { plan: "free", city_tier: "metro", beta_opt_in: false } },
  pro: { label: "Pro member", traits: { plan: "pro", city_tier: "metro", beta_opt_in: false } },
  vip_beta: { label: "VIP beta", traits: { plan: "free", city_tier: "metro", beta_opt_in: true } },
  free_tier2: { label: "Free · Tier 2 city", traits: { plan: "free", city_tier: "tier2", beta_opt_in: false } },
};
export const DEFAULT_PERSONA = "free_metro";
export const CHECKOUT_FLOWS = ["classic", "express_sheet", "split_pay"];

export function resolveEnvironmentKey(env = process.env) {
  if (env.FLAGSMITH_ENVIRONMENT_KEY) return env.FLAGSMITH_ENVIRONMENT_KEY;
  if (env.CRAVE_SEED_FILE) {
    try {
      return JSON.parse(readFileSync(env.CRAVE_SEED_FILE, "utf8")).environmentKey ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

export function encodePreviewIdentity(slotId, userId) {
  return `fm:${slotId}:${userId}`;
}

const DEFAULTS = {
  checkout_flow: { enabled: true, value: "classic" },
  delivery_eta_mode: { enabled: true, value: JSON.stringify({ etaMins: 38, fee: 0, label: "Standard" }) },
  loyalty_upsell_bar: { enabled: false, value: null },
  surge_fee_banner: { enabled: false, value: JSON.stringify({ surgeFee: 19 }) },
  member_discount: { enabled: false, value: JSON.stringify({ discountPct: 10 }) },
  split_pay_config: { enabled: true, value: JSON.stringify({ installments: 3, minOrderValue: 240 }) },
};

function defaultFlagHandler(featureName) {
  const found = DEFAULTS[featureName] ?? { enabled: false, value: null };
  return new DefaultFlag(found.value, found.enabled);
}

let client = null;
let clientKey = null;

function getClient(env = process.env) {
  const environmentKey = resolveEnvironmentKey(env);
  if (!environmentKey) return null;
  if (client && clientKey === environmentKey) return client;
  const apiUrl = env.FLAGSMITH_API_URL ?? "http://localhost:4001/api/v1";
  client = new Flagsmith({
    environmentKey,
    apiUrl: apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`,
    requestTimeoutSeconds: 3,
    retries: 0,
    enableAnalytics: false,
    defaultFlagHandler,
  });
  clientKey = environmentKey;
  return client;
}

/** Who is this request? Preview tiles carry the slot cookie; real users do not. */
export function identityFor({ slot, userId }) {
  return slot ? encodePreviewIdentity(slot, userId) : userId;
}

/** Evaluates the UI flags for one request. Prices come from crave-pricing, not from here. */
export async function evaluateFlags({ slot, userId, personaId }) {
  const known = Boolean(PERSONAS[personaId]);
  const persona = PERSONAS[known ? personaId : DEFAULT_PERSONA];
  const identifier = identityFor({ slot, userId });
  const base = { slot, identifier, personaId: known ? personaId : DEFAULT_PERSONA, traits: persona.traits };
  const sdk = getClient();
  if (!sdk) return { ...base, ...fromFlags(null), source: "defaults (Flagsmith not seeded)" };
  try {
    // Preview identities are transient so no QA identity is ever stored; the shim enforces this too.
    const flags = await sdk.getIdentityFlags(identifier, persona.traits, Boolean(slot));
    return { ...base, ...fromFlags(flags), source: slot ? "Flagsmith (preview)" : "Flagsmith" };
  } catch (error) {
    console.warn("[crave-web] flag evaluation failed, using defaults:", error instanceof Error ? error.message : error);
    return { ...base, ...fromFlags(null), source: "defaults (Flagsmith unreachable)" };
  }
}

function parseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export function fromFlags(flags) {
  const read = (name) => {
    const fallback = DEFAULTS[name] ?? { enabled: false, value: null };
    if (!flags) return fallback;
    try {
      const flag = flags.getFlag(name);
      return { enabled: flag.enabled, value: flag.value };
    } catch {
      return fallback;
    }
  };
  const checkout = read("checkout_flow");
  const value = String(checkout.value);
  const deliveryFlag = read("delivery_eta_mode");
  const deliveryJson = parseJson(deliveryFlag.value, { etaMins: 38, fee: 0, label: "Standard" });
  const surgeFlag = read("surge_fee_banner");
  const surgeJson = parseJson(surgeFlag.value, { surgeFee: 19 });
  const discountFlag = read("member_discount");
  const discountJson = parseJson(discountFlag.value, { discountPct: 10 });
  const splitPayFlag = read("split_pay_config");
  const splitPayJson = parseJson(splitPayFlag.value, { installments: 3, minOrderValue: 240 });

  return {
    checkoutFlow: checkout.enabled && CHECKOUT_FLOWS.includes(value) ? value : "classic",
    loyaltyUpsell: Boolean(read("loyalty_upsell_bar").enabled),
    surgeBanner: Boolean(surgeFlag.enabled),
    surgeFee: surgeFlag.enabled ? Number(surgeJson.surgeFee ?? 19) : 0,
    deliveryConfig: {
      enabled: Boolean(deliveryFlag.enabled),
      etaMins: Number(deliveryJson.etaMins ?? 38),
      fee: Number(deliveryJson.fee ?? 0),
      label: String(deliveryJson.label ?? "Standard"),
    },
    memberDiscount: {
      enabled: Boolean(discountFlag.enabled),
      discountPct: discountFlag.enabled ? Number(discountJson.discountPct ?? 0) : 0,
    },
    splitPayConfig: {
      enabled: Boolean(splitPayFlag.enabled),
      installments: Number(splitPayJson.installments ?? 3),
      minOrderValue: Number(splitPayJson.minOrderValue ?? 240),
    },
  };
}
