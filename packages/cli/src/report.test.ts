import assert from "node:assert/strict";
import test from "node:test";
import { renderHtmlReport } from "./report.js";

test("static HTML escapes matrix labels and reports absent server verification", async () => {
  const html = await renderHtmlReport({
    runId: "run",
    flowId: "flow",
    startedAt: new Date().toISOString(),
    plan: {
      runId: "run",
      matrixName: "<script>",
      strategy: "exhaustive",
      totalCombinations: 1,
      slots: [],
    },
    results: [],
    quarantine: { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 0 },
    summary: { passed: 0, failed: 0, errored: 0 },
  }, "artifacts");
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("Server-side verification unavailable"));
});
