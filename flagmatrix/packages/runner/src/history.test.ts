import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { RunReport } from "@flagmatrix/contracts";
import { RunHistory } from "./history.js";

const q = { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 0 };
const vp = { id: "d", label: "D", width: 1280, height: 800, isMobile: false };
function report(runId: string, startedAt: string, failed = false, writes = 0): RunReport {
  return {
    runId, flowId: "checkout", startedAt, finishedAt: startedAt,
    plan: { runId, matrixName: "m", strategy: "exhaustive", totalCombinations: 1, slots: [{ id: "slot_1", label: "Free Metro · Express", picks: {}, traits: {}, flagOverrides: {}, viewport: vp, baseline: true, extra: false }] },
    results: [{ slotId: "slot_1", flowId: "checkout", status: failed ? "failed" : "passed", steps: [], quarantine: q, ...(failed ? { failure: { kind: "obstructed", caption: "Upsell covers Place Order." } } : {}) }],
    quarantine: { ...q, writesForwarded: writes },
    summary: { passed: failed ? 0 : 1, failed: failed ? 1 : 0, errored: 0 },
  } as RunReport;
}

test("save, list newest first, get", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "fm-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = new RunHistory(dir);
  await history.save("shop", report("run-a", "2026-11-27T10:00:00.000Z"));
  await history.save("shop", report("run-b", "2026-11-27T11:00:00.000Z", true));
  await history.save("shop", report("run-c", "2026-11-27T12:00:00.000Z", false, 1));
  await history.save("other", report("run-z", "2026-11-27T09:00:00.000Z"));
  const list = await history.list("shop");
  assert.deepEqual(list.map((r) => r.runId), ["run-c", "run-b", "run-a"]);
  assert.equal(list[0]!.experimentSafe, false);
  assert.equal(list[2]!.experimentSafe, true);
  assert.deepEqual(list[1]!.failingTiles, [{ slotId: "slot_1", label: "Free Metro · Express", caption: "Upsell covers Place Order." }]);
  assert.equal((await history.list("shop", 1)).length, 1);
  assert.equal((await history.get("shop", "run-a"))?.runId, "run-a");
  assert.equal(await history.get("shop", "missing"), null);
  assert.equal(await history.get("shop", "../etc"), null);
  assert.deepEqual(await history.list("nobody"), []);
});
