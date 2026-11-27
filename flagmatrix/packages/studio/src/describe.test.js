import { test } from "node:test";
import assert from "node:assert/strict";
import { describeTile, describePlan, flowSummary, describeStep, humanize, joinList } from "./public/describe.js";
import { sampleMatrix, sampleFlow, localPlan } from "./dev/fakes.js";

const matrix = sampleMatrix();
const plan = localPlan(matrix, "t");
const slot = (picks, extra = {}) => ({ id: "slot_9", label: "x", picks, traits: {}, flagOverrides: {}, viewport: matrix.viewport, baseline: false, extra: false, ...extra });

test("tile sentence: who from the persona description, what from flag and variant names", () => {
  const t = describeTile(slot({ persona: "free_metro", checkout_flow: "express_sheet", delivery_eta_mode: "standard" }), matrix);
  assert.equal(t.who, "Free plan users in metro cities");
  assert.equal(t.sentence, "Free plan users in metro cities who get Express sheet in Checkout flow and get Standard estimate in Delivery estimate");
  assert.deepEqual(t.flags.map((f) => [f.flag, f.variant]), [["Checkout flow", "Express sheet"], ["Delivery estimate", "Standard estimate"]]);
});

test("tile sentence: falls back to the persona label, mentions phones and disabled flags", () => {
  const m = structuredClone(matrix);
  delete m.dimensions[0].values[0].description;
  m.dimensions[1].values[1].enabled = false;
  const t = describeTile(slot({ persona: "free_metro", checkout_flow: "express_sheet" }, { viewport: { id: "m", label: "Mobile", width: 390, height: 844, isMobile: true } }), m);
  assert.equal(t.who, "Free metro");
  assert.match(t.sentence, /^Free metro who have Checkout flow turned off, on a phone$/);
  assert.equal(t.mobile, true);
});

test("baseline tile reads as 'every flag at its default'; no persona means everyone", () => {
  const base = describeTile(slot({ persona: "pro_member", checkout_flow: "classic", delivery_eta_mode: "standard" }, { baseline: true }), matrix);
  assert.equal(base.sentence, "Pro plan members with every flag at its default");
  const m = structuredClone(matrix); m.dimensions.shift();
  assert.equal(describeTile(slot({ checkout_flow: "split_pay" }), m).who, "Everyone");
});

test("describePlan covers every slot and reports the reduction", () => {
  const d = describePlan(plan, matrix);
  assert.equal(d.totalCombinations, 18);
  assert.ok(d.count < 18 + 1 && d.count >= 9, `count ${d.count}`);
  assert.equal(d.tiles.length, plan.slots.length);
  assert.ok(d.tiles.every((t) => t.sentence.length > 10));
});

test("flow summary joins step labels with arrows; unlabelled steps are humanised", () => {
  assert.equal(flowSummary(sampleFlow()), "Add to cart → Checkout → Place order → Order confirmed");
  const bare = { id: "f", label: "F", steps: [{ action: "goto", path: "/menu" }, { action: "click", target: { testId: "place-order" } }, { action: "fill", target: { testId: "coupon-code" }, text: "SAVE10" }] };
  assert.equal(flowSummary(bare), "Open /menu → Click Place order → Type \"SAVE10\" into Coupon code");
  assert.equal(describeStep({ action: "expectText", target: { testId: "total" }, text: "$10" }), 'Check Total says "$10"');
});

test("helpers", () => {
  assert.equal(humanize("loyalty-upsell_bar"), "Loyalty upsell bar");
  assert.equal(joinList(["a", "b", "c"]), "a, b and c");
});
