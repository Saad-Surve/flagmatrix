// Wording helpers shared by the views.
const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const formatDate = (iso) => (iso ? dateFmt.format(new Date(iso)) : "");
export function ago(iso) {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** "2 of 10 versions failed" / "All 10 versions passed" for a RunReport or RunSummary-like { summary }. */
export function headline(summary) {
  const total = summary.passed + summary.failed + summary.errored;
  const bad = summary.failed + summary.errored;
  if (!total) return { text: "Nothing ran", tone: "run" };
  if (!bad) return { text: total === 1 ? "The version passed" : `All ${total} versions passed`, tone: "pass" };
  return { text: `${bad} of ${total} versions ${bad === 1 ? "has a problem" : "have a problem"}`, tone: "fail" };
}

/** Safety verdict from a RunReport: what the badge says, in plain words. */
export function safety(report) {
  const q = report.quarantine ?? {};
  const v = report.verification;
  if ((q.writesForwarded ?? 0) > 0) {
    return { tone: "bad", title: `Test traffic reached Flagsmith: ${plural(q.writesForwarded, "request")} went through`, sub: "FlagMatrix forwarded requests that can store data. Treat this experiment's numbers with care and check the Flagsmith identities list." };
  }
  if (!v) {
    return { tone: "unknown", title: "Couldn't verify: add an admin token", sub: `FlagMatrix blocked ${plural(q.eventBatchesBlocked ?? 0, "event batch", "event batches")} itself, but could not ask Flagsmith to confirm that nothing was stored. Set FLAGSMITH_ADMIN_TOKEN to turn this check on.` };
  }
  if (v.previewIdentitiesStored > 0 || v.experimentEventsDelta > 0) {
    return { tone: "bad", title: `Test data reached Flagsmith: ${plural(v.previewIdentitiesStored, "identity", "identities")}, ${plural(v.experimentEventsDelta, "event")}`, sub: "Flagsmith reports test users or experiment events stored during this run. If real visitors were active during the run, some of these may be theirs." };
  }
  return { tone: "ok", title: "No test data reached your experiment", sub: "Flagsmith confirms 0 test users and 0 experiment events were stored during this run." };
}

/** One sentence for a failure, with the step it happened at. */
export function failureSentence(failure, steps = []) {
  const step = failure.stepIndex !== undefined ? steps.find((s) => s.index === failure.stepIndex) : undefined;
  const where = step?.label ? ` at "${step.label}"` : failure.stepIndex !== undefined ? ` at step ${failure.stepIndex + 1}` : "";
  return { caption: failure.caption, where };
}

export const KIND_TITLES = {
  obstructed: "Something is covering a button", not_found: "A button or element is missing", not_visible: "An element isn't visible",
  disabled: "A button is disabled", text_mismatch: "The text on the page is different", timeout: "The page took too long",
  http_5xx: "The app returned a server error", console_error: "The page logged an error", navigation: "The page didn't load", internal: "FlagMatrix hit a problem of its own",
};
