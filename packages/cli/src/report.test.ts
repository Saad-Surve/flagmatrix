import assert from "node:assert/strict";
import test from "node:test";
import type { RunReport } from "@flagmatrix/contracts";
import { renderHtmlReport } from "./report.js";

const slot = (id: string, label: string, extra: object = {}, mobile = false) => ({
  id, label, picks: {}, traits: {}, flagOverrides: {}, extra: false, baseline: false,
  viewport: { id: "v", label: "V", width: mobile ? 390 : 1280, height: mobile ? 844 : 800, isMobile: mobile },
  ...extra,
});
const q = { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 0 };

function base(overrides: Partial<RunReport> = {}): RunReport {
  return {
    runId: "run", flowId: "flow", startedAt: new Date().toISOString(),
    plan: {
      runId: "run", matrixName: "<script>", strategy: "pairwise", totalCombinations: 12,
      slots: [slot("slot_1", "Baseline <b>", { baseline: true }), slot("slot_2", "Free Metro · Express Sheet", {}, true)],
    },
    results: [
      { slotId: "slot_1", flowId: "flow", status: "passed", steps: [], quarantine: q },
      { slotId: "slot_2", flowId: "flow", status: "failed", steps: [], quarantine: q,
        failure: { kind: "assertion", caption: "Loyalty upsell bar covers Place Order button.", detail: "call log <line>" } as never },
    ],
    quarantine: q,
    summary: { passed: 1, failed: 1, errored: 0 },
    ...overrides,
  } as RunReport;
}

test("escapes labels and reports absent verification honestly", async () => {
  const html = await renderHtmlReport(base(), "artifacts");
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("Baseline &lt;b&gt;"));
  assert.ok(html.includes("not verified (no admin credentials)"));
});

test("uses slot labels, badges, summary header and collapsed detail", async () => {
  const html = await renderHtmlReport(base(), "artifacts");
  assert.ok(html.includes("Free Metro · Express Sheet"));
  assert.ok(html.includes("<code>slot_2</code>"));
  assert.ok(html.includes("Mobile 390×844"));
  assert.ok(html.includes('class="badge baseline"'));
  assert.ok(html.includes("1 passed") && html.includes("1 failed"));
  assert.ok(html.includes("Strategy: pairwise · 12 combinations → 2 tiles"));
  assert.ok(html.indexOf("Loyalty upsell bar") < html.indexOf("<details>"));
  assert.ok(html.includes("<details><summary>Technical detail</summary><pre>call log &lt;line&gt;</pre>"));
});

test("shows explicit verification numbers when present", async () => {
  const html = await renderHtmlReport(base({
    verification: { checkedAt: new Date().toISOString(), previewIdentitiesStored: 0, experimentEventsDelta: 0 },
  }), "artifacts");
  assert.ok(html.includes("Verified against Flagsmith: 0 preview identities stored · 0 experiment events recorded during the run"));
  assert.ok(!html.includes("not verified"));
});

test("renders an Experiment integrity callout only when impacts exist", async () => {
  assert.ok(!(await renderHtmlReport(base(), "artifacts")).includes("Experiment integrity"));
  const html = await renderHtmlReport(base({
    experimentImpacts: [{
      experimentId: 1, experimentName: "Checkout flow A/B/C", featureName: "checkout_flow", status: "running",
      variant: "express_sheet", variantLabel: "Express <Sheet>", variantWeight: 40, affectedPersonas: ["Free Metro"],
      affectedSlotIds: ["slot_2"], metricNames: ["order_placed"], severity: "invalidates",
      message: "Checkout flow A/B/C is unreliable: express_sheet (40% of traffic) is broken for Free Metro users, so order_placed will under-count that variant.",
    }],
  }), "artifacts");
  assert.ok(html.includes("<h2>Experiment integrity</h2>"));
  assert.ok(html.includes("is unreliable: express_sheet (40% of traffic)"));
  assert.ok(html.includes("Express &lt;Sheet&gt;"));
  assert.ok(html.includes("affected tiles: Free Metro · Express Sheet"));
  assert.ok(html.includes('class="integrity invalidates"'));
  assert.ok(html.includes("Skews experiment"));
  assert.ok(html.indexOf("Experiment integrity") < html.indexOf('<main class="grid">'));
});
