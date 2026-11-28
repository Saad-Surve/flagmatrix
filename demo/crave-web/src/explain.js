import { PERSONAS } from "./flags.js";

const SEGMENT_DEFINITIONS = [
  {
    id: "vip_beta",
    name: "vip_beta",
    label: "VIP beta testers",
    priority: 1,
    ruleText: "beta_opt_in = true",
    matches: (traits) => Boolean(traits.beta_opt_in),
  },
  {
    id: "pro_members",
    name: "pro_members",
    label: "Crave Pro members",
    priority: 2,
    ruleText: 'plan = "pro"',
    matches: (traits) => traits.plan === "pro",
  },
  {
    id: "free_metro_users",
    name: "free_metro_users",
    label: "Free-plan metro customers",
    priority: 3,
    ruleText: 'plan = "free" AND city_tier = "metro"',
    matches: (traits) => traits.plan === "free" && traits.city_tier === "metro",
  },
];

const CHECKOUT_META = {
  classic: { label: "Classic review", weight: "40%", variant: "Variant A (control)" },
  express_sheet: { label: "Express sheet", weight: "40%", variant: "Variant B" },
  split_pay: { label: "Split Pay", weight: "20%", variant: "Variant C" },
};

/** Evaluates Flagsmith segment membership and override priority for a visitor's traits. */
export function evaluateSegments(traits = {}) {
  const matched = SEGMENT_DEFINITIONS.filter((seg) => seg.matches(traits));
  const active = matched[0] ?? null;
  let priorityNote = null;
  if (matched.length > 1) {
    priorityNote = `Matches ${matched.map((m) => m.name).join(" and ")}. Flagsmith evaluates overrides in priority order, so ${active.name} wins.`;
  } else if (active) {
    priorityNote = `Matched ${active.name} (${active.ruleText}).`;
  } else {
    priorityNote = "Matches no Flagsmith segments — receives environment default flag values.";
  }
  return { matched, active, priorityNote };
}

/**
 * Builds the plain-English "Behind the scenes" explanation strictly from the live
 * evaluated flag values returned by Flagsmith and crave-pricing.
 */
export function buildBehindTheScenes({ config, eta }) {
  const persona = PERSONAS[config.personaId] ?? PERSONAS.free_metro;
  const segments = evaluateSegments(config.traits);
  const activeSeg = segments.active?.id ?? null;
  const flowMeta = CHECKOUT_META[config.checkoutFlow] ?? CHECKOUT_META.classic;

  const liveEtaMins = eta?.etaMins ?? config.deliveryConfig?.etaMins ?? 38;
  const liveEtaLabel = eta?.etaLabel ?? config.deliveryConfig?.label ?? "Standard";
  const liveDeliveryFee = eta?.deliveryFee ?? config.deliveryConfig?.fee ?? 0;

  const checkoutWhy = config.slot
    ? `Forced to ${flowMeta.label} inside FlagMatrix preview slot ${config.slot} (normal traffic uses the ${flowMeta.weight} A/B/C split).`
    : `Assigned to ${flowMeta.variant} of the Checkout flow A/B/C experiment (${flowMeta.weight} of visitors; metric: order_placed).`;

  const deliveryWhy = (() => {
    if (activeSeg === "vip_beta" && liveEtaLabel === "Beta Priority") {
      return segments.matched.length > 1
        ? "vip_beta override outranks free_metro_users in Flagsmith segment priority, unlocking free 22-min Beta Priority."
        : "vip_beta segment override grants free Beta Priority delivery.";
    }
    if (activeSeg === "pro_members" && liveEtaLabel === "Priority") {
      return "pro_members segment override waives the delivery fee and sets Priority dispatch.";
    }
    if (activeSeg === "free_metro_users" && liveEtaLabel === "Express") {
      return "free_metro_users segment override enables 18-min Express courier dispatch at ₹29.";
    }
    if (!activeSeg && liveEtaLabel === "Standard") {
      return "Environment default config applies because this visitor is outside metro/Pro/beta segments.";
    }
    return `Live JSON config returned "${liveEtaLabel}" (${liveEtaMins} min, ${liveDeliveryFee ? `₹${liveDeliveryFee}` : "Free"}) from Flagsmith.`;
  })();

  const loyaltyWhy = (() => {
    if (config.loyaltyUpsell) {
      return activeSeg === "free_metro_users"
        ? "On — because you are a Free-plan customer in a metro city (free_metro_users)."
        : "On — enabled in Flagsmith for this visitor.";
    }
    if (activeSeg === "vip_beta") {
      return "Off — suppressed by vip_beta segment override (even though you are on Free in a metro city).";
    }
    if (activeSeg === "pro_members") {
      return "Off — suppressed for pro_members because you already have Crave Pro.";
    }
    return "Off — environment default is off outside free_metro_users.";
  })();

  const surgeWhy = (() => {
    if (config.surgeBanner) {
      return activeSeg === "free_metro_users"
        ? `On — free_metro_users sees the demand banner and pays a ₹${config.surgeFee} surge fee.`
        : `On (₹${config.surgeFee} surge fee) — enabled at the Flagsmith environment or override level for this visitor.`;
    }
    if (activeSeg === "vip_beta") {
      return "Off — vip_beta priority override waives metro surge pricing.";
    }
    if (activeSeg === "pro_members") {
      return "Off — pro_members override waives metro surge pricing.";
    }
    return "Off — environment default is off outside metro peak segments.";
  })();

  const discountPct = config.memberDiscount?.discountPct ?? 0;
  const discountEnabled = Boolean(config.memberDiscount?.enabled && discountPct > 0);
  const discountWhy = discountEnabled
    ? activeSeg === "pro_members"
      ? `On (${discountPct}% off items) — pro_members segment override applies automatically in the Java pricing service.`
      : `On (${discountPct}% off items) — enabled in Flagsmith for this visitor.`
    : "Off — only enabled for the pro_members segment.";

  const splitCfg = config.splitPayConfig ?? { enabled: true, installments: 3, minOrderValue: 240 };
  const splitPayWhy = splitCfg.enabled
    ? `Global JSON config sets ${splitCfg.installments} weekly instalments with a ₹${splitCfg.minOrderValue} minimum order check in crave-pricing.`
    : "Off — Split Pay remote config is currently disabled in Flagsmith.";

  const flags = [
    {
      key: "checkout_flow",
      label: "Checkout flow",
      reader: "crave-web + Browser SDK",
      valueText: flowMeta.label,
      stateTone: "variant",
      why: checkoutWhy,
    },
    {
      key: "delivery_eta_mode",
      label: "Delivery ETA & fee",
      reader: "crave-pricing (Java)",
      valueText: `${liveEtaMins} min · ${liveEtaLabel} · ${liveDeliveryFee ? `₹${liveDeliveryFee}` : "Free"}`,
      stateTone: "config",
      why: deliveryWhy,
    },
    {
      key: "loyalty_upsell_bar",
      label: "Loyalty upsell bar",
      reader: "crave-web (Node)",
      valueText: config.loyaltyUpsell ? "On" : "Off",
      stateTone: config.loyaltyUpsell ? "on" : "off",
      why: loyaltyWhy,
    },
    {
      key: "surge_fee_banner",
      label: "Surge pricing",
      reader: "crave-web + crave-pricing",
      valueText: config.surgeBanner ? `On (+₹${config.surgeFee})` : "Off",
      stateTone: config.surgeBanner ? "on" : "off",
      why: surgeWhy,
    },
    {
      key: "member_discount",
      label: "Member discount",
      reader: "crave-pricing (Java)",
      valueText: discountEnabled ? `${discountPct}% off` : "Off",
      stateTone: discountEnabled ? "on" : "off",
      why: discountWhy,
    },
    {
      key: "split_pay_config",
      label: "Split Pay rules",
      reader: "crave-pricing (Java)",
      valueText: splitCfg.enabled ? `${splitCfg.installments}× · min ₹${splitCfg.minOrderValue}` : "Off",
      stateTone: splitCfg.enabled ? "config" : "off",
      why: splitPayWhy,
    },
  ];

  return {
    visitor: {
      personaLabel: persona.label,
      personaId: config.personaId,
      identifier: config.identifier,
      source: config.source ?? "Flagsmith",
      traits: config.traits,
      segments,
    },
    flags,
  };
}
