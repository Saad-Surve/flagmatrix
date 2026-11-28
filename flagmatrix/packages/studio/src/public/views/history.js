import { h } from "../dom.js";
import { failureList } from "./parts.js";
import { formatDate, headline } from "../format.js";

export async function historyView(ctx, { id }) {
  const enc = encodeURIComponent(id);
  const [detail, { runs }] = await Promise.all([ctx.api(`/api/apps/${enc}`), ctx.api(`/api/apps/${enc}/runs`)]);
  return h("div",
    h("div.page-head", h("div", h("div.crumbs", h("a", { href: `#/app/${enc}` }, detail.app.name)), h("h1", "Run history"))),
    runs.length ? h("ol.history-list", runs.map((r) => {
      const hd = headline(r.summary);
      return h("li", h("a.run-row", { href: `#/app/${enc}/run/${encodeURIComponent(r.runId)}` },
        h("div.run-info", h(`h2.run-title.${hd.tone}`, hd.text),
          h("time.muted.small", { datetime: r.startedAt }, formatDate(r.startedAt))),
        h("span.small.run-safety", { class: r.experimentSafe ? "muted" : "fail" }, r.experimentSafe ? "No test data leaks detected" : "Test data reached Flagsmith"),
        failureList(r, 3)));
    })) : h("div.empty", h("h2", "No runs yet"), h("p", "Completed runs and their results will appear here."),
      h("div", h("a.btn", { href: `#/app/${enc}` }, "Back to the app"))));
}
