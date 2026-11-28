// Wording and date helpers shared by the views.
const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
export const formatDate = (iso) => (iso ? dateFmt.format(new Date(iso)) : "");
export function ago(iso) {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** Summary counts for a RunReport or RunSummary: { total, passed, failed, text, tone } */
export function headline(summary) {
  const passed = summary?.passed ?? 0;
  const failed = (summary?.failed ?? 0) + (summary?.errored ?? 0);
  const total = passed + failed;
  if (!total) return { total: 0, passed: 0, failed: 0, text: "Nothing ran", tone: "run" };
  if (!failed) return { total, passed, failed, text: total === 1 ? "The version passed" : `All ${total} versions passed`, tone: "pass" };
  return { total, passed, failed, text: total === 1 ? "The version failed" : `${failed} of ${total} versions failed`, tone: "fail" };
}

/** Concise safety verdict from a RunReport for the quiet run-header line and click details. */
export function safety(report) {
  const q = report.quarantine ?? {};
  const v = report.verification;
  if ((q.writesForwarded ?? 0) > 0) {
    return {
      tone: "bad",
      line: `Experiment data: ${plural(q.writesForwarded, "write")} reached Flagsmith`,
      title: `Test traffic reached Flagsmith: ${plural(q.writesForwarded, "request")} went through`,
      sub: "FlagMatrix forwarded requests that can store data. Treat this experiment's numbers with care and check the Flagsmith identities list.",
    };
  }
  if (!v) {
    return {
      tone: "unknown",
      line: `Experiment data: unverified — blocked ${plural(q.eventBatchesBlocked ?? 0, "event batch", "event batches")} locally`,
      title: "Couldn't verify with Flagsmith: add an admin token",
      sub: `FlagMatrix blocked ${plural(q.eventBatchesBlocked ?? 0, "event batch", "event batches")} itself, but could not ask Flagsmith to confirm that nothing was stored. Set FLAGSMITH_ADMIN_TOKEN to turn this check on.`,
    };
  }
  if (v.previewIdentitiesStored > 0 || v.experimentEventsDelta > 0) {
    return {
      tone: "bad",
      line: `Experiment data: leak detected — Flagsmith stored ${plural(v.previewIdentitiesStored, "test user")} and ${plural(v.experimentEventsDelta, "event")}`,
      title: `Test data reached Flagsmith: ${plural(v.previewIdentitiesStored, "identity", "identities")}, ${plural(v.experimentEventsDelta, "event")}`,
      sub: "Flagsmith reports test users or experiment events stored during this run. If real visitors were active during the run, some of these may be theirs.",
    };
  }
  return {
    tone: "ok",
    line: "Experiment data: clean — Flagsmith stored 0 test users and 0 events",
    title: "No test data reached your experiment",
    sub: `Flagsmith confirms 0 test users and 0 experiment events were stored during this run (${plural(q.eventBatchesBlocked ?? 0, "event batch", "event batches")} blocked by the shim).`,
  };
}

/** One sentence for a failure, with the step it happened at. */
export function failureSentence(failure, steps = []) {
  const step = failure.stepIndex !== undefined ? steps.find((s) => s.index === failure.stepIndex) : undefined;
  const where = step?.label ? ` at "${step.label}"` : failure.stepIndex !== undefined ? ` at step ${failure.stepIndex + 1}` : "";
  return { caption: failure.caption, where };
}

export const KIND_TITLES = {
  obstructed: "Something is covering a button",
  not_found: "A button or element is missing",
  not_visible: "An element isn't visible",
  disabled: "A button is disabled",
  text_mismatch: "The text on the page is different",
  timeout: "The page took too long",
  http_5xx: "The app returned a server error",
  console_error: "The page logged an error",
  navigation: "The page didn't load",
  internal: "FlagMatrix hit a problem of its own",
};
