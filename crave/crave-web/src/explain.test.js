import test from "node:test";
import assert from "node:assert/strict";
import { fromFlags } from "./flags.js";
import { buildBehindTheScenes, evaluateSegments } from "./explain.js";

test("evaluateSegments respects Flagsmith priority when vip_beta and free_metro_users both match", () => {
  const res = evaluateSegments({ plan: "free", city_tier: "metro", beta_opt_in: true });
  assert.deepEqual(res.matched.map((s) => s.id), ["vip_beta", "free_metro_users"]);
  assert.equal(res.active.id, "vip_beta");
  assert.match(res.priorityNote, /vip_beta wins/);
});

test("evaluateSegments returns no active segment for tier-2 free users", () => {
  const res = evaluateSegments({ plan: "free", city_tier: "tier2", beta_opt_in: false });
  assert.equal(res.matched.length, 0);
  assert.equal(res.active, null);
});

test("fromFlags parses remote JSON configs for discount, surge, delivery, and split pay", () => {
  const map = {
    checkout_flow: { enabled: true, value: "split_pay" },
    loyalty_upsell_bar: { enabled: false, value: null },
    surge_fee_banner: { enabled: true, value: '{"surgeFee":25}' },
    delivery_eta_mode: { enabled: true, value: '{"etaMins":26,"fee":0,"label":"Priority"}' },
    member_discount: { enabled: true, value: '{"discountPct":10}' },
    split_pay_config: { enabled: true, value: '{"installments":3,"minOrderValue":240}' },
  };
  const evaluated = fromFlags({ getFlag: (name) => map[name] });
  assert.equal(evaluated.checkoutFlow, "split_pay");
  assert.equal(evaluated.surgeBanner, true);
  assert.equal(evaluated.surgeFee, 25);
  assert.equal(evaluated.deliveryConfig.label, "Priority");
  assert.equal(evaluated.memberDiscount.discountPct, 10);
  assert.equal(evaluated.splitPayConfig.minOrderValue, 240);
});

test("buildBehindTheScenes reflects live flag overrides even when toggled globally", () => {
  const config = {
    personaId: "pro",
    identifier: "crave-123",
    source: "Flagsmith",
    slot: null,
    traits: { plan: "pro", city_tier: "metro", beta_opt_in: false },
    checkoutFlow: "classic",
    loyaltyUpsell: false,
    surgeBanner: true,
    surgeFee: 19,
    deliveryConfig: { enabled: true, etaMins: 26, fee: 0, label: "Priority" },
    memberDiscount: { enabled: true, discountPct: 10 },
    splitPayConfig: { enabled: true, installments: 3, minOrderValue: 240 },
  };
  const bts = buildBehindTheScenes({ config, eta: { etaMins: 26, etaLabel: "Priority", deliveryFee: 0 } });
  const surge = bts.flags.find((f) => f.key === "surge_fee_banner");
  assert.equal(surge.valueText, "On (+₹19)");
  assert.match(surge.why, /Flagsmith environment or override level/);
});
