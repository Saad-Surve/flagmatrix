/**
 * slot-result.json — what the runner produces per slot per flow.
 * The Studio UI and the CLI HTML report both render from these.
 */
import { z } from "zod";
import { Id } from "./matrix.js";
import { Plan, SlotId } from "./slot.js";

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

/** A rectangle in CSS pixels of the tile's viewport (the screenshot is the viewport). */
export const Box = z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() });

export const Failure = z.object({
  kind: FailureKind,
  /** Plain English, shown on the red tile: "Loyalty upsell bar covers Place Order button." */
  caption: z.string().min(1),
  /** Raw technical detail for the report. */
  detail: z.string().optional(),
  stepIndex: z.number().int().nonnegative().optional(),
  selector: z.string().optional(),
  /** For "obstructed": readable name of the covering element (see CONTRACTS.md). */
  interceptedBy: z.string().optional(),
  /** Where to outline on the screenshot: the covering element for "obstructed", else the target element when it exists. */
  box: Box.optional(),
});

export const StepStatus = z.enum(["passed", "failed", "skipped"]);

/**
 * Screenshots are files, never base64 in events/reports. The runner writes
 * JPEG (quality 75) to <artifactsDir>/<runId>/<slotId>/<stepIndex>.jpg and the
 * Studio serves that dir at ARTIFACTS_URL_PREFIX. Only the CLI's standalone
 * HTML report inlines images.
 */
export const ARTIFACTS_URL_PREFIX = "/artifacts";

export function artifactPath(runId: string, slotId: string, stepIndex: number): string {
  return `${ARTIFACTS_URL_PREFIX}/${encodeURIComponent(runId)}/${slotId}/${stepIndex}.jpg`;
}

/** A root-relative artifact URL such as /artifacts/r1/slot_1/3.jpg */
const ArtifactUrl = z.string().regex(/^\/artifacts\/[^/]+\/slot_\d+\/\d+\.jpg$/, "use artifactPath()");

export const StepResult = z.object({
  index: z.number().int().nonnegative(),
  action: z.string(),
  label: z.string().optional(),
  status: StepStatus,
  durationMs: z.number().nonnegative(),
  screenshot: ArtifactUrl.optional(),
});

/**
 * What the SHIM counted. It can only see traffic that went through it, so this
 * is not proof on its own — see Verification.
 */
export const QuarantineStats = z.object({
  /** Event/analytics requests dropped. */
  eventBatchesBlocked: z.number().int().nonnegative(),
  /** Identity calls rewritten to transient. */
  identitiesForcedTransient: z.number().int().nonnegative(),
  /** Requests forwarded upstream that could persist data. Must be 0. */
  writesForwarded: z.number().int().nonnegative(),
});

/**
 * Checked against real Flagsmith after the run (by the runner/CLI, via the
 * admin API). This is the proof behind the "0 QA writes" badge.
 */
export const Verification = z.object({
  checkedAt: z.iso.datetime(),
  /** Identities in the environment whose identifier starts with "fm:". Must be 0. */
  previewIdentitiesStored: z.number().int().nonnegative(),
  /** Experiment events recorded during the run window. Must be 0. */
  experimentEventsDelta: z.number().int().nonnegative(),
});

/**
 * A running Flagsmith experiment whose variant is broken in at least one tile.
 * Those users can't complete the flow, so the experiment's metrics will
 * under-count that variant. One impact per (experiment, variant).
 */
export const ExperimentImpact = z.object({
  experimentId: z.number().int(),
  experimentName: z.string(),
  featureName: z.string(),
  /** Experiment status in Flagsmith, e.g. "running". */
  status: z.string(),
  /** The flag value that is broken, e.g. "express_sheet". */
  variant: z.string(),
  variantLabel: z.string(),
  /** Percentage (0-100) of experiment traffic assigned to this variant, if known. */
  variantWeight: z.number().min(0).max(100).optional(),
  affectedPersonas: z.array(z.string()),
  affectedSlotIds: z.array(SlotId),
  metricNames: z.array(z.string()),
  /** "invalidates" = the failure blocks the flow, so metrics are unreliable. */
  severity: z.enum(["invalidates", "degrades"]),
  /** Plain English summary for the Studio panel and the CLI report. */
  message: z.string().min(1),
});

export const SlotStatus = z.enum(["queued", "running", "passed", "failed", "error"]);

export const SlotResult = z.object({
  slotId: SlotId,
  flowId: Id,
  status: SlotStatus,
  startedAt: z.iso.datetime().optional(),
  durationMs: z.number().nonnegative().optional(),
  steps: z.array(StepResult),
  failure: Failure.optional(),
  /** Last screenshot, used as the tile image. */
  finalScreenshot: ArtifactUrl.optional(),
  /** Shim counts attributed to this slot. */
  quarantine: QuarantineStats,
});

/** One run = one flow across every slot. Studio keys tiles by slotId alone. */
export const RunReport = z.object({
  runId: z.string().min(1),
  flowId: Id,
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  plan: Plan,
  results: z.array(SlotResult),
  /** Shim totals for the run. */
  quarantine: QuarantineStats,
  /** Absent if the post-run check could not run (no admin credentials). */
  verification: Verification.optional(),
  /** Running experiments skewed by failures in this run. Absent if not checked (no admin credentials) or none. */
  experimentImpacts: z.array(ExperimentImpact).optional(),
  summary: z.object({
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    errored: z.number().int().nonnegative(),
  }),
});

export type FailureKind = z.infer<typeof FailureKind>;
export type Box = z.infer<typeof Box>;
export type Failure = z.infer<typeof Failure>;
export type StepResult = z.infer<typeof StepResult>;
export type QuarantineStats = z.infer<typeof QuarantineStats>;
export type Verification = z.infer<typeof Verification>;
export type ExperimentImpact = z.infer<typeof ExperimentImpact>;
export type SlotStatus = z.infer<typeof SlotStatus>;
export type SlotResult = z.infer<typeof SlotResult>;
export type RunReport = z.infer<typeof RunReport>;

/** True only when the shim forwarded no writes AND (if checked) Flagsmith shows nothing stored. */
export function isExperimentSafe(report: RunReport): boolean {
  if (report.quarantine.writesForwarded > 0) return false;
  const v = report.verification;
  return !v || (v.previewIdentitiesStored === 0 && v.experimentEventsDelta === 0);
}

/** CLI exit code: 0 only when every slot passed and the run was experiment-safe. */
export function exitCodeFor(report: RunReport): 0 | 1 {
  const { failed, errored } = report.summary;
  return failed === 0 && errored === 0 && isExperimentSafe(report) ? 0 : 1;
}
