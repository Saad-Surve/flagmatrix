/**
 * slot-result.json — what the runner produces per slot per flow.
 * The Studio UI and the CLI HTML report both render from these.
 */
import { z } from "zod";
import { Id } from "./matrix.js";
import { Plan } from "./slot.js";

export const FailureKind = z.enum([
  "obstructed", // another element intercepts the click (the upsell-bar bug)
  "not_found",
  "not_visible",
  "disabled",
  "text_mismatch",
  "timeout",
  "http_5xx",
  "console_error",
  "navigation",
  "internal", // runner bug, not an app bug
]);

export const Failure = z.object({
  kind: FailureKind,
  /** Plain English, shown on the red tile: "Loyalty upsell bar covers Place Order button." */
  caption: z.string(),
  /** Raw technical detail for the report. */
  detail: z.string().optional(),
  stepIndex: z.number().int().nonnegative().optional(),
  selector: z.string().optional(),
  /** For "obstructed": a description of the covering element. */
  interceptedBy: z.string().optional(),
});

export const StepStatus = z.enum(["passed", "failed", "skipped"]);

export const StepResult = z.object({
  index: z.number().int().nonnegative(),
  action: z.string(),
  label: z.string().optional(),
  status: StepStatus,
  durationMs: z.number().nonnegative(),
  /** Path relative to the report dir, or a URL served by the Studio. */
  screenshot: z.string().optional(),
});

export const QuarantineStats = z.object({
  /** Event/analytics requests dropped by the shim. */
  eventBatchesBlocked: z.number().int().nonnegative(),
  /** Identity calls rewritten to transient. */
  identitiesForcedTransient: z.number().int().nonnegative(),
  /** Must be 0. Any non-zero value means something leaked to real Flagsmith. */
  qaWrites: z.number().int().nonnegative(),
});

export const SlotStatus = z.enum(["queued", "running", "passed", "failed", "error"]);

export const SlotResult = z.object({
  slotId: z.string(),
  flowId: Id,
  status: SlotStatus,
  startedAt: z.iso.datetime().optional(),
  durationMs: z.number().nonnegative().optional(),
  steps: z.array(StepResult),
  failure: Failure.optional(),
  /** Last screenshot, used as the tile image. */
  finalScreenshot: z.string().optional(),
  quarantine: QuarantineStats,
});

export const RunReport = z.object({
  runId: z.string(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  plan: Plan,
  results: z.array(SlotResult),
  quarantine: QuarantineStats,
  summary: z.object({
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    errored: z.number().int().nonnegative(),
  }),
});

export type FailureKind = z.infer<typeof FailureKind>;
export type Failure = z.infer<typeof Failure>;
export type StepResult = z.infer<typeof StepResult>;
export type QuarantineStats = z.infer<typeof QuarantineStats>;
export type SlotStatus = z.infer<typeof SlotStatus>;
export type SlotResult = z.infer<typeof SlotResult>;
export type RunReport = z.infer<typeof RunReport>;

/** CLI exit code: 0 only when every slot passed and nothing leaked. */
export function exitCodeFor(report: RunReport): 0 | 1 {
  const { failed, errored } = report.summary;
  return failed === 0 && errored === 0 && report.quarantine.qaWrites === 0 ? 0 : 1;
}
