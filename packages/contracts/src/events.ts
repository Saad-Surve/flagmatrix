/**
 * Live events streamed runner -> Studio over WebSocket (one JSON message each).
 *
 * - One runId = one flow executed across every slot, so the Studio keys tiles
 *   by slotId alone.
 * - Tiles are rendered from step screenshots (artifact URLs, never base64);
 *   there is no live screencast in v1.
 */
import type { Plan } from "./slot.js";
import type { Failure, QuarantineStats, RunReport, SlotStatus, StepResult } from "./result.js";

export type RunEvent =
  | { type: "run_queued"; runId: string; position: number }
  | { type: "run_started"; runId: string; plan: Plan; flowId: string }
  | { type: "slot_status"; runId: string; slotId: string; status: SlotStatus }
  | { type: "slot_step"; runId: string; slotId: string; step: StepResult }
  | { type: "slot_failed"; runId: string; slotId: string; failure: Failure }
  | { type: "quarantine"; runId: string; total: QuarantineStats; perSlot: Record<string, QuarantineStats> }
  | { type: "run_finished"; runId: string; report: RunReport };
