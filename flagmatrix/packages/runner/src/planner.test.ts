import assert from "node:assert/strict";
import test from "node:test";
import { generatePlan } from "./planner.js";

const matrix = {
  version: 1,
  name: "coverage",
  app: { baseUrl: "http://localhost:3000" },
  flagsmith: { apiUrl: "http://localhost:8000/api/v1", environmentKey: "env" },
  dimensions: [
    { id: "persona", kind: "persona", label: "Persona", values: [
      { id: "a", label: "A", traits: { plan: "free" } },
      { id: "b", label: "B", traits: { plan: "pro" } },
    ] },
    { id: "checkout", kind: "flag", label: "Checkout", feature: "checkout", values: [
      { id: "control", label: "Control", enabled: true, control: true },
      { id: "variant", label: "Variant", enabled: false },
    ] },
    { id: "banner", kind: "flag", label: "Banner", feature: "banner", values: [
      { id: "off", label: "Off", enabled: false, control: true },
      { id: "on", label: "On", enabled: true },
    ] },
  ],
  extraTiles: [{
    viewport: { id: "mobile", label: "Mobile", width: 390, height: 844, isMobile: true },
    picks: { persona: "b", checkout: "variant" },
  }],
  flows: [{ id: "flow", label: "Flow", steps: [{ action: "goto", path: "/" }] }],
  strategy: { mode: "pairwise", exhaustiveMax: 1 },
};

test("pairwise plan is deterministic, preserves the baseline, and covers every pair", () => {
  const first = generatePlan(matrix, "test-run");
  const second = generatePlan(matrix, "test-run");
  assert.deepEqual(first, second);
  assert.equal(first.strategy, "pairwise");
  assert.equal(first.slots[0]?.baseline, true);
  assert.equal(first.slots[0]?.picks.checkout, "control");
  assert.equal(first.slots.at(-1)?.extra, true);
  assert.equal(first.slots.at(-1)?.viewport.id, "mobile");
  assert.equal(first.totalCombinations, 8);
  const dimensions = matrix.dimensions;
  for (let i = 0; i < dimensions.length; i++) {
    for (let j = i + 1; j < dimensions.length; j++) {
      for (const left of dimensions[i]!.values) {
        for (const right of dimensions[j]!.values) {
          assert.ok(first.slots.some((slot) => slot.picks[dimensions[i]!.id] === left.id && slot.picks[dimensions[j]!.id] === right.id),
            `missing pair ${dimensions[i]!.id}=${left.id}, ${dimensions[j]!.id}=${right.id}`);
        }
      }
    }
  }
});

test("auto mode uses exhaustive generation below the configured limit", () => {
  const plan = generatePlan({ ...matrix, strategy: { mode: "auto", exhaustiveMax: 8 } });
  assert.equal(plan.strategy, "exhaustive");
  assert.equal(plan.totalCombinations, 8);
  assert.equal(plan.slots.length, 9);
});
