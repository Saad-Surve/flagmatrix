import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  Plan,
  RunReport,
  DEFAULT_SHIM_URL,
  ShimStats,
  SlotResult,
  artifactPath,
  isEventRequestPath,
  mergeTraits,
  resolveShimUrl,
  decodePreviewIdentity,
  emptyQuarantineStats,
  encodePreviewIdentity,
  exitCodeFor,
  isExperimentSafe,
  parseMatrix,
  type Slot,
} from "./index.js";

const example = JSON.parse(
  readFileSync(new URL("../../../examples/checkout.matrix.json", import.meta.url), "utf8"),
);

const slot: Slot = {
  id: "slot_1",
  label: "Free Metro · Express Sheet",
  picks: { persona: "free_metro", checkout_flow: "express_sheet" },
  traits: { plan: "free", city_tier: "metro", beta_opt_in: false },
  flagOverrides: {
    checkout_flow: { enabled: true, value: "express_sheet" },
    delivery_eta_mode: { enabled: true, value: '{"etaMins":18,"fee":29,"label":"Express"}' },
  },
  viewport: { id: "desktop", label: "Desktop", width: 1280, height: 800, isMobile: false },
  baseline: false,
  extra: false,
};

const plan = { runId: "r1", matrixName: "Shop checkout", strategy: "exhaustive", totalCombinations: 4, slots: [slot] };

const slotResult = {
  slotId: "slot_1",
  flowId: "checkout",
  status: "failed",
  startedAt: "2026-11-27T10:00:00.000Z",
  durationMs: 4200,
  steps: [
    { index: 0, action: "goto", status: "passed", durationMs: 800, screenshot: "/artifacts/r1/slot_1/0.jpg" },
    { index: 3, action: "click", label: "Place Order", status: "failed", durationMs: 5000 },
  ],
  failure: {
    kind: "obstructed",
    caption: "Loyalty upsell bar covers Place Order button.",
    stepIndex: 3,
    selector: '[data-testid="place-order"]',
    interceptedBy: "Loyalty upsell bar",
  },
  finalScreenshot: "/artifacts/r1/slot_1/3.jpg",
  quarantine: { eventBatchesBlocked: 2, identitiesForcedTransient: 1, writesForwarded: 0 },
};

function report(overrides: Partial<RunReport> = {}): RunReport {
  return RunReport.parse({
    runId: "r1",
    flowId: "checkout",
    startedAt: "2026-11-27T10:00:00.000Z",
    finishedAt: "2026-11-27T10:00:09.000Z",
    plan,
    results: [slotResult],
    quarantine: { eventBatchesBlocked: 3, identitiesForcedTransient: 4, writesForwarded: 0 },
    verification: { checkedAt: "2026-11-27T10:00:10.000Z", previewIdentitiesStored: 0, experimentEventsDelta: 0 },
    summary: { passed: 4, failed: 0, errored: 0 },
    ...overrides,
  });
}

// --- matrix.json -----------------------------------------------------------

test("example checkout matrix parses and fills defaults", () => {
  const m = parseMatrix(example);
  assert.equal(m.dimensions.length, 3);
  assert.equal(m.strategy.mode, "auto");
  assert.equal(m.strategy.exhaustiveMax, 6);
  assert.equal(m.viewport.isMobile, false);
  assert.equal(m.extraTiles.length, 1);
  assert.equal(m.extraTiles[0]!.viewport.isMobile, true);
});

test("matrix defaults viewport and extraTiles when omitted", () => {
  const { viewport: _v, extraTiles: _e, ...rest } = structuredClone(example);
  const m = parseMatrix(rest);
  assert.equal(m.viewport.id, "desktop");
  assert.deepEqual(m.extraTiles, []);
});

test("matrix rejects unknown step actions", () => {
  const bad = structuredClone(example);
  bad.flows[0].steps.push({ action: "hover", target: { testId: "x" } });
  assert.throws(() => parseMatrix(bad));
});

test("matrix rejects a second persona dimension", () => {
  const bad = structuredClone(example);
  bad.dimensions.push({ ...structuredClone(bad.dimensions[0]), id: "persona2" });
  assert.throws(() => parseMatrix(bad), /at most one persona/);
});

test("matrix rejects duplicate dimension ids, value ids and features", () => {
  const dupDim = structuredClone(example);
  dupDim.dimensions[1].id = "persona";
  assert.throws(() => parseMatrix(dupDim), /duplicate dimension id/);

  const dupVal = structuredClone(example);
  dupVal.dimensions[1].values[1].id = "classic";
  assert.throws(() => parseMatrix(dupVal), /duplicate value id/);

  const dupFeature = structuredClone(example);
  dupFeature.dimensions.push({ ...structuredClone(dupFeature.dimensions[1]), id: "checkout_again" });
  assert.throws(() => parseMatrix(dupFeature), /used by two dimensions/);
});

test("matrix rejects object flag values (JSON config must be a string)", () => {
  const bad = structuredClone(example);
  bad.dimensions[1].values[0].value = { etaMins: 18 };
  assert.throws(() => parseMatrix(bad));

  const ok = structuredClone(example);
  ok.dimensions[1].values[0].value = '{"etaMins":18}';
  assert.doesNotThrow(() => parseMatrix(ok));
});

test("matrix rejects extraTiles picks that name unknown dimensions or values", () => {
  const badDim = structuredClone(example);
  badDim.extraTiles[0].picks = { nope: "x" };
  assert.throws(() => parseMatrix(badDim), /unknown dimension/);

  const badVal = structuredClone(example);
  badVal.extraTiles[0].picks = { persona: "nope" };
  assert.throws(() => parseMatrix(badVal), /unknown value/);

  const baseline = structuredClone(example);
  baseline.extraTiles[0].picks = "baseline";
  assert.doesNotThrow(() => parseMatrix(baseline));
});

// --- plan / slot -----------------------------------------------------------

test("plan round-trips through JSON", () => {
  const parsed = Plan.parse(JSON.parse(JSON.stringify(plan)));
  assert.deepEqual(parsed, plan);
});

test("plan rejects bad slot ids, empty slots and duplicate slot ids", () => {
  assert.throws(() => Plan.parse({ ...plan, slots: [{ ...slot, id: "3" }] }));
  assert.throws(() => Plan.parse({ ...plan, slots: [] }));
  assert.throws(() => Plan.parse({ ...plan, slots: [slot, slot] }), /duplicate slot id/);
});

// --- results ---------------------------------------------------------------

test("slot result round-trips through JSON", () => {
  const parsed = SlotResult.parse(JSON.parse(JSON.stringify(slotResult)));
  assert.deepEqual(parsed, slotResult);
});

test("slot result rejects unknown failure kinds and empty captions", () => {
  assert.throws(() => SlotResult.parse({ ...slotResult, failure: { ...slotResult.failure, kind: "boom" } }));
  assert.throws(() => SlotResult.parse({ ...slotResult, failure: { ...slotResult.failure, caption: "" } }));
});

test("run report round-trips through JSON", () => {
  const r = report();
  assert.deepEqual(RunReport.parse(JSON.parse(JSON.stringify(r))), r);
});

test("run report experimentImpacts is optional and validated", () => {
  assert.equal(report().experimentImpacts, undefined);
  const impact = {
    experimentId: 1, experimentName: "Checkout flow A/B/C", featureName: "checkout_flow", status: "running",
    variant: "express_sheet", variantLabel: "Express Sheet", variantWeight: 40,
    affectedPersonas: ["Free Metro"], affectedSlotIds: ["slot_1"], metricNames: ["order_placed"],
    severity: "invalidates", message: "Checkout flow A/B/C is unreliable.",
  };
  const r = report({ experimentImpacts: [impact as never] });
  assert.deepEqual(RunReport.parse(JSON.parse(JSON.stringify(r))).experimentImpacts, [impact]);
  assert.throws(() => report({ experimentImpacts: [{ ...impact, severity: "bad" } as never] }));
  assert.throws(() => report({ experimentImpacts: [{ ...impact, affectedSlotIds: ["x"] } as never] }));
});

test("shim stats parse", () => {
  const stats = ShimStats.parse({
    runId: "r1",
    total: emptyQuarantineStats(),
    perSlot: { slot_1: emptyQuarantineStats() },
    unknownSlotRejected: 0,
    planRegisteredAt: null,
  });
  assert.equal(stats.total.writesForwarded, 0);
});

// --- identity --------------------------------------------------------------

test("preview identity round-trips and rejects plain ids", () => {
  const id = encodePreviewIdentity("slot_3", "user42");
  assert.equal(id, "fm:slot_3:user42");
  assert.deepEqual(decodePreviewIdentity(id), { slotId: "slot_3", userId: "user42" });
  assert.deepEqual(decodePreviewIdentity("fm:slot_3:a:b"), { slotId: "slot_3", userId: "a:b" });
  assert.equal(decodePreviewIdentity("user42"), null);
  assert.throws(() => encodePreviewIdentity("3", "user42"));
  assert.throws(() => encodePreviewIdentity("slot_3", ""));
});

// --- exit code / experiment safety -----------------------------------------

test("exit code is 0 only when everything passed and nothing leaked", () => {
  assert.equal(exitCodeFor(report()), 0);
  assert.equal(exitCodeFor(report({ summary: { passed: 3, failed: 1, errored: 0 } })), 1);
  assert.equal(exitCodeFor(report({ summary: { passed: 3, failed: 0, errored: 1 } })), 1);
});

test("experiment safety fails on forwarded writes or stored preview data", () => {
  assert.equal(isExperimentSafe(report()), true);
  assert.equal(isExperimentSafe(report({ verification: undefined })), true);
  assert.equal(isExperimentSafe(report({ quarantine: { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 1 } })), false);
  const leaked = { checkedAt: "2026-11-27T10:00:10.000Z", previewIdentitiesStored: 2, experimentEventsDelta: 0 };
  assert.equal(isExperimentSafe(report({ verification: leaked })), false);
  assert.equal(exitCodeFor(report({ verification: { ...leaked, previewIdentitiesStored: 0, experimentEventsDelta: 5 } })), 1);
});

// --- protocol helpers ------------------------------------------------------

test("screenshots must be artifact URLs, never base64", () => {
  assert.equal(artifactPath("r1", "slot_3", 2), "/artifacts/r1/slot_3/2.jpg");
  const withBase64 = { ...slotResult, finalScreenshot: "data:image/png;base64,iVBORw0KGgo=" };
  assert.throws(() => SlotResult.parse(withBase64), /artifactPath/);
});

test("slot traits win over app traits; other app traits are kept", () => {
  const merged = mergeTraits(
    [
      { trait_key: "plan", trait_value: "pro" },
      { trait_key: "orders_count", trait_value: 7 },
    ],
    { plan: "free", city_tier: "metro" },
  );
  assert.deepEqual(Object.fromEntries(merged.map((t) => [t.trait_key, t.trait_value])), {
    plan: "free",
    orders_count: 7,
    city_tier: "metro",
  });
  assert.deepEqual(mergeTraits(undefined, { plan: "free" }), [{ trait_key: "plan", trait_value: "free" }]);
});

test("shim URL resolves flag, then env, then default", () => {
  assert.equal(resolveShimUrl("http://x:1/", { FLAGMATRIX_SHIM_URL: "http://env:2" }), "http://x:1");
  assert.equal(resolveShimUrl(undefined, { FLAGMATRIX_SHIM_URL: "http://env:2" }), "http://env:2");
  assert.equal(resolveShimUrl(undefined, {}), DEFAULT_SHIM_URL);
});

test("event paths are recognised; flag and identity paths are not", () => {
  for (const p of ["/api/v1/events/", "/v1/events", "/v1/events?x=1", "/api/v1/analytics/flags/", "/api/v2/analytics/flags/"]) {
    assert.equal(isEventRequestPath(p), true, p);
  }
  for (const p of ["/api/v1/flags/", "/api/v1/identities/?identifier=a", "/api/v1/eventsource"]) {
    assert.equal(isEventRequestPath(p), false, p);
  }
});

test("Failure.box is optional and validated", async () => {
  const { Failure } = await import("./result.js");
  assert.equal(Failure.parse({ kind: "obstructed", caption: "x" }).box, undefined);
  assert.deepEqual(Failure.parse({ kind: "obstructed", caption: "x", box: { x: 1, y: 2.5, width: 300, height: 40 } }).box, { x: 1, y: 2.5, width: 300, height: 40 });
  assert.throws(() => Failure.parse({ kind: "obstructed", caption: "x", box: { x: 1, y: 2, width: -1, height: 4 } }));
  assert.throws(() => Failure.parse({ kind: "obstructed", caption: "x", box: { x: 1 } }));
});
