import assert from "node:assert/strict";
import test from "node:test";
import { ExperimentImpact, type Dimension, type Plan, type SlotResult } from "@flagmatrix/contracts";
import { computeExperimentImpacts, toExperimentDef, type ExperimentDef } from "./experiments.js";

const q = { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 0 };
const viewport = { id: "d", label: "D", width: 1280, height: 800, isMobile: false };
const dimensions: Dimension[] = [
  { id: "persona", kind: "persona", label: "User", values: [
    { id: "free_metro", label: "Free Metro", traits: {} }, { id: "pro", label: "Pro", traits: {} }] },
  { id: "checkout_flow", kind: "flag", label: "Checkout", feature: "checkout_flow", values: [
    { id: "classic", label: "Classic", enabled: true, value: "classic" },
    { id: "express_sheet", label: "Express Sheet", enabled: true, value: "express_sheet" }] },
];
const slot = (n: number, persona: string, flow: string, extra: object = {}) => ({
  id: `slot_${n}`, label: `${persona} · ${flow}`, picks: { persona, checkout_flow: flow }, traits: {},
  flagOverrides: { checkout_flow: { enabled: true, value: flow }, other: { enabled: true, value: "x" } },
  viewport, baseline: false, extra: false, ...extra,
});
const plan = { runId: "r", matrixName: "m", strategy: "exhaustive", totalCombinations: 4, slots: [
  slot(1, "free_metro", "classic"), slot(2, "free_metro", "express_sheet"),
  slot(3, "pro", "express_sheet"), slot(4, "pro", "classic"),
] } as unknown as Plan;
const pass = (n: number): SlotResult => ({ slotId: `slot_${n}`, flowId: "f", status: "passed", steps: [], quarantine: q });
const fail = (n: number, kind: string): SlotResult => ({ slotId: `slot_${n}`, flowId: "f", status: "failed", steps: [], quarantine: q, failure: { kind, caption: "x" } } as SlotResult);
const experiment: ExperimentDef = {
  id: 1, name: "Checkout flow A/B/C", status: "running", featureName: "checkout_flow", metricNames: ["order_placed"],
  variants: [{ value: "classic", weight: 40 }, { value: "express_sheet", weight: 40 }, { value: "split_pay", weight: 20 }],
};

test("failed slot in a running experiment variant produces one invalidating impact", () => {
  const impacts = computeExperimentImpacts(plan, [pass(1), fail(2, "obstructed"), pass(3), pass(4)], [experiment], dimensions);
  assert.equal(impacts.length, 1);
  const [impact] = impacts;
  ExperimentImpact.parse(impact);
  assert.equal(impact!.variant, "express_sheet");
  assert.equal(impact!.variantLabel, "Express Sheet");
  assert.equal(impact!.variantWeight, 40);
  assert.equal(impact!.severity, "invalidates");
  assert.deepEqual(impact!.affectedPersonas, ["Free Metro"]);
  assert.deepEqual(impact!.affectedSlotIds, ["slot_2"]);
  assert.equal(impact!.message, "Checkout flow A/B/C is unreliable: express_sheet (40% of traffic) is broken for Free Metro users, so order_placed will under-count that variant.");
});

test("aggregates personas and slots per variant", () => {
  const impacts = computeExperimentImpacts(plan, [pass(1), fail(2, "timeout"), fail(3, "not_found"), pass(4)], [experiment], dimensions);
  assert.equal(impacts.length, 1);
  assert.deepEqual(impacts[0]!.affectedPersonas, ["Free Metro", "Pro"]);
  assert.deepEqual(impacts[0]!.affectedSlotIds, ["slot_2", "slot_3"]);
  assert.match(impacts[0]!.message, /Free Metro and Pro users/);
});

test("separate impacts per variant; non-blocking failures degrade", () => {
  const impacts = computeExperimentImpacts(plan, [fail(1, "console_error"), fail(2, "disabled"), pass(3), pass(4)], [experiment], dimensions);
  assert.deepEqual(impacts.map((i) => [i.variant, i.severity]), [["express_sheet", "invalidates"], ["classic", "degrades"]]);
  assert.match(impacts[1]!.message, /may be skewed/);
});

test("ignores passing runs, errors, non-running experiments and other features", () => {
  assert.deepEqual(computeExperimentImpacts(plan, [pass(1), pass(2), pass(3), pass(4)], [experiment], dimensions), []);
  const errored = { ...fail(2, "internal"), status: "error" } as SlotResult;
  assert.deepEqual(computeExperimentImpacts(plan, [errored], [experiment], dimensions), []);
  assert.deepEqual(computeExperimentImpacts(plan, [fail(2, "obstructed")], [{ ...experiment, status: "paused" }], dimensions), []);
  assert.deepEqual(computeExperimentImpacts(plan, [fail(2, "obstructed")], [{ ...experiment, featureName: "other_flag" }], dimensions), []);
});

test("works without dimensions or weights", () => {
  const impacts = computeExperimentImpacts(plan, [fail(2, "obstructed")], [{ ...experiment, variants: [] }]);
  assert.equal(impacts[0]!.variantWeight, undefined);
  assert.equal(impacts[0]!.variantLabel, "express_sheet");
  assert.deepEqual(impacts[0]!.affectedPersonas, ["free_metro · express_sheet"]);
  assert.doesNotMatch(impacts[0]!.message, /traffic/);
});

test("toExperimentDef reads the live detail shape (control = 100 - sum)", () => {
  const def = toExperimentDef({
    id: 1, name: "Checkout flow A/B/C", status: "running",
    feature: { name: "checkout_flow", initial_value: "classic", multivariate_options: [
      { id: 1, string_value: "express_sheet", default_percentage_allocation: 0 },
      { id: 2, string_value: "split_pay", default_percentage_allocation: 0 }] },
    metrics: [{ metric_name: "order_placed" }],
    experiment_rollout: { feature_state_value: { value: "classic" }, multivariate_feature_state_values: [
      { multivariate_feature_option: 1, percentage_allocation: 40 }, { multivariate_feature_option: 2, percentage_allocation: 20 }] },
  });
  assert.deepEqual(def?.variants, [{ value: "classic", weight: 40 }, { value: "express_sheet", weight: 40 }, { value: "split_pay", weight: 20 }]);
  assert.deepEqual(def?.metricNames, ["order_placed"]);
});

test("toExperimentDef leaves weights unknown when only zero defaults exist", () => {
  const def = toExperimentDef({ id: 2, name: "n", status: "running", feature: { name: "f", initial_value: "a", multivariate_options: [{ id: 1, string_value: "b", default_percentage_allocation: 0 }] } });
  assert.deepEqual(def?.variants, [{ value: "a" }, { value: "b" }]);
});
