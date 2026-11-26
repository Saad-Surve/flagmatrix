/**
 * Live events streamed runner -> Studio over WebSocket (one JSON message each).
 * Tiles are rendered from screenshots taken after each step (no live screencast in v1).
 */
import type { Plan } from "./slot.js";
import type { Failure, QuarantineStats, RunReport, SlotStatus, StepResult } from "./result.js";

export type RunEvent =
  | { type: "run_queued"; runId: string; position: number }
  | { type: "run_started"; runId: string; plan: Plan; flowId: string }
  | { type: "slot_status"; runId: string; slotId: string; status: SlotStatus }
  | { type: "slot_step"; runId: string; slotId: string; step: StepResult }
  | { type: "slot_failed"; runId: string; slotId: string; failure: Failure }
  | { type: "quarantine"; stats: QuarantineStats }
  | { type: "run_finished"; runId: string; report: RunReport };

/** Shim -> anyone: GET /__flagmatrix/stats returns this. */
export const SHIM_STATS_PATH = "/__flagmatrix/stats";
