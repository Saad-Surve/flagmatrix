import { test } from "node:test";
import assert from "node:assert/strict";
import { describeTile, describePlan, describeFailures, flagName, friendlyLabel, variantPhrase, flowSummary, describeStep, humanize, joinList } from "./public/describe.js";
import { sampleMatrix, sampleFlow, localPlan } from "./dev/fakes.js";

const matrix = sampleMatrix();
const plan = localPlan(matrix, "t");
const slot = (picks, extra = {}) => ({ id: "slot_9", label: "x", picks, traits: {}, flagOverrides: {}, viewport: matrix.viewport, baseline: false, extra: false, ...extra });

test("tile sentence: short and human, who \u00b7 what", () => {
  const t = describeTile(slot({ persona: "free_metro", checkout_flow: "express_sheet", delivery_eta_mode: "standard" }), matrix);
  assert.equal(t.who, "Free plan users in metro cities");
  assert.equal(t.sentence, "Free plan users in metro cities \u00b7 Express sheet checkout and Delivery estimate: standard estimate");
  assert.equal(t.onPhrase, "Free plan users in metro cities on express sheet checkout and Delivery estimate: standard estimate");
  assert.deepEqual(t.flags.map((f) => [f.flag, f.variant]), [["Checkout flow", "Express sheet"], ["Delivery estimate", "Standard estimate"]]);
});

test("tile sentence: falls back to the persona label, mentions phones and disabled flags", () => {
  const m = structuredClone(matrix);
  delete m.dimensions[0].values[0].description;
  m.dimensions[1].values[1].enabled = false;
  const t = describeTile(slot({ persona: "free_metro", checkout_flow: "express_sheet" }, { viewport: { id: "m", label: "Mobile", width: 390, height: 844, isMobile: true } }), m);
  assert.equal(t.who, "Free metro");
  assert.equal(t.sentence, "Free metro \u00b7 Checkout flow off \u00b7 on a phone");
  assert.equal(t.mobile, true);
});

test("baseline tile reads as 'normal settings'; no persona means everyone", () => {
  const base = describeTile(slot({ persona: "pro_member", checkout_flow: "classic", delivery_eta_mode: "standard" }, { baseline: true }), matrix);
  assert.equal(base.sentence, "Pro plan members \u00b7 Normal settings");
  const m = structuredClone(matrix); m.dimensions.shift();
  assert.equal(describeTile(slot({ checkout_flow: "split_pay" }), m).who, "Everyone");
});

test("flag and variant names: no '(experiment)' suffix, raw values humanised, written labels kept", () => {
  assert.equal(flagName({ label: "Checkout Flow (experiment)", feature: "checkout_flow" }), "Checkout flow");
  assert.equal(flagName({ label: "Checkout flow", feature: "checkout_flow" }), "Checkout flow");
  assert.equal(flagName({ label: "Express checkout", feature: "checkout_flow" }), "Express checkout");
  assert.equal(friendlyLabel("Express Sheet", "express_sheet"), "Express sheet");
  assert.equal(friendlyLabel("express_sheet", "express_sheet"), "Express sheet");
  assert.equal(friendlyLabel("PayPal", "paypal"), "PayPal");
  assert.equal(variantPhrase("Checkout flow", "Split pay"), "Split pay checkout");
  assert.equal(variantPhrase("Loyalty upsell bar", "On"), "Loyalty upsell bar: on");
});

test("failure lines say which version failed and group identical captions across desktop and phone", () => {
  const tile = (slotId, mobile) => ({ slotId, onPhrase: "Free-plan customers on express sheet checkout", mobile });
  const lines = describeFailures([
    { slotId: "a", caption: "Loyalty upsell bar covers Place order button." }, { slotId: "b", caption: "Loyalty upsell bar covers Place order button." },
    { slotId: "c", caption: "Place order is disabled." },
  ], [tile("a", false), tile("b", true), { slotId: "c", onPhrase: "Pro members on split pay checkout", mobile: false }]);
  assert.deepEqual(lines.map((l) => l.text), [
    "Free-plan customers on express sheet checkout \u2014 Loyalty upsell bar covers Place order button (on desktop and on a phone).",
    "Pro members on split pay checkout \u2014 Place order is disabled.",
  ]);
});

test("describePlan covers every slot and reports the reduction", () => {
  const d = describePlan(plan, matrix);
  assert.equal(d.totalCombinations, 18);
  assert.ok(d.count < 18 + 1 && d.count >= 9, `count ${d.count}`);
  assert.equal(d.tiles.length, plan.slots.length);
  assert.ok(d.tiles.every((t) => t.sentence.length > 10));
  assert.equal(d.mainCount + d.extraCount, d.count);
});

test("flow summary includes every step, preserving the author's labels", () => {
  assert.equal(flowSummary(sampleFlow()), "Open the home page → Add to cart → Checkout → Place order → Order confirmed");
  assert.equal(flowSummary({ steps: [
    { action: "goto", path: "/menu" },
    { action: "click", target: { testId: "open-checkout" }, label: " " },
    { action: "fill", target: { testId: "coupon_code" }, text: "SAVE10" },
    { action: "expectVisible", target: { testId: "orderConfirmed" } },
  ] }), "Open /menu → Open checkout → Coupon code → Order confirmed");
  assert.equal(describeStep({ action: "click", target: { id: "place-order" } }), "Click Place order");
  assert.equal(describeStep({ action: "expectText", target: { testId: "total" }, text: "$10" }), 'Check Total says "$10"');
});

test("helpers", () => {
  assert.equal(humanize("loyalty-upsell_bar"), "Loyalty upsell bar");
  assert.equal(joinList(["a", "b", "c"]), "a, b and c");
});
