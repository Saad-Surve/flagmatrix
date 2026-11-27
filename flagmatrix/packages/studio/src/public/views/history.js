import { h } from "../dom.js";
import { formatDate, headline, plural } from "../format.js";

export async function historyView(ctx, { id }) {
  const enc = encodeURIComponent(id);
  const [detail, { runs }] = await Promise.all([ctx.api(`/api/apps/${enc}`), ctx.api(`/api/apps/${enc}/runs`)]);
  return h("div",
    h("div.page-head", h("div", h("div.crumbs", h("a", { href: `#/app/${enc}` }, detail.app.name)), h("h1", "Run history"))),
    runs.length ? h("div.lines", { style: { marginTop: "24px" } }, runs.map((r) => {
      const hd = headline(r.summary);
      return h("a.run-row", { href: `#/app/${enc}/run/${encodeURIComponent(r.runId)}` },
        h("span.muted", formatDate(r.startedAt)),
        h("div", h(`div.run-title.${hd.tone}`, hd.text), r.failingTiles.length ? h("div.run-fails", r.failingTiles.slice(0, 2).map((t) => t.caption || t.label).join(" ")) : null),
        h("span.small", { class: r.experimentSafe ? "muted" : "", style: r.experimentSafe ? {} : { color: "var(--fail)", fontWeight: 650 } }, r.experimentSafe ? "No test data stored" : "Test data reached Flagsmith"));
    })) : h("div.empty", h("h1", "No runs yet"), h("p", "Runs appear here with the versions that failed.")));
}
