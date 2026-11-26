import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  decodePreviewIdentity,
  encodePreviewIdentity,
  exitCodeFor,
  parseMatrix,
  type RunReport,
} from "./index.js";

const example = JSON.parse(
  readFileSync(new URL("../examples/crave.matrix.json", import.meta.url), "utf8"),
);

test("crave example matrix parses and fills defaults", () => {
  const m = parseMatrix(example);
  assert.equal(m.dimensions.length, 2);
  assert.equal(m.strategy.mode, "auto");
  assert.equal(m.strategy.exhaustiveMax, 6);
  assert.equal(m.viewports[0]!.isMobile, false);
});

test("matrix rejects unknown step actions", () => {
  const bad = structuredClone(example);
  bad.flows[0].steps.push({ action: "hover", target: { testId: "x" } });
  assert.throws(() => parseMatrix(bad));
});

test("preview identity round-trips and rejects plain ids", () => {
  const id = encodePreviewIdentity("slot_3", "user42");
  assert.equal(id, "fm:slot_3:user42");
  assert.deepEqual(decodePreviewIdentity(id), { slotId: "slot_3", userId: "user42" });
  assert.equal(decodePreviewIdentity("user42"), null);
  assert.throws(() => encodePreviewIdentity("3", "user42"));
});

test("exit code fails on any failed slot or QA write", () => {
  const base: RunReport = {
    runId: "r1",
    startedAt: new Date().toISOString(),
    plan: { matrixName: "x", strategy: "exhaustive", totalCombinations: 1, slots: [] as never },
    results: [],
    quarantine: { eventBatchesBlocked: 3, identitiesForcedTransient: 4, qaWrites: 0 },
    summary: { passed: 4, failed: 0, errored: 0 },
  };
  assert.equal(exitCodeFor(base), 0);
  assert.equal(exitCodeFor({ ...base, summary: { passed: 3, failed: 1, errored: 0 } }), 1);
  assert.equal(exitCodeFor({ ...base, quarantine: { ...base.quarantine, qaWrites: 1 } }), 1);
});
