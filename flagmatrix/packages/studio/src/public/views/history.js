// Run history: dense table with tabular counts and relative timestamps (absolute on hover).
import { h, icon } from "../dom.js";
import { ago, formatDate, headline } from "../format.js";

export async function historyView(ctx, { id }) {
  const enc = encodeURIComponent(id);
  const [detail, { runs }] = await Promise.all([ctx.api(`/api/apps/${enc}`), ctx.api(`/api/apps/${enc}/runs`)]);
  const flowNames = new Map((detail.flows ?? []).map((f) => [f.id, f.label]));

  return h("div",
    h("div.page-head",
      h("div.page-head-main",
        h("h1", "Run history"),
        h("p.page-meta", `${detail.app.name} · ${runs.length} recorded ${runs.length === 1 ? "run" : "runs"}`)),
      h("div.actions", h("a.btn.sm", { href: `#/app/${enc}` }, "Back to app"))),
    runs.length
      ? h("div.section-stack",
        h("div.table-wrap",
          h("table.data-table",
            h("thead", h("tr",
              h("th", "Time"),
              h("th", "Flow"),
              h("th.num", "Versions"),
              h("th.num", "Passed"),
              h("th.num", "Failed"),
              h("th", "Data clean"),
              h("th", "Notes"))),
            h("tbody", runs.map((r) => {
              const hd = headline(r.summary);
              const href = `#/app/${enc}/run/${encodeURIComponent(r.runId)}`;
              const flowLabel = flowNames.get(r.flowId) ?? r.flowId ?? "Flow";
              const note = r.failureLines?.[0]?.text ?? r.failingTiles?.[0]?.caption ?? "All checks passed";
              return h("tr.clickable", { onclick: (e) => { if (!e.target.closest("a")) ctx.go(href); } },
                h("td", h("a", { href, title: formatDate(r.startedAt), style: { fontWeight: "600" } }, ago(r.startedAt))),
                h("td", flowLabel),
                h("td.num", String(hd.total)),
                h("td.num.glyph-pass", String(hd.passed)),
                h("td.num", { class: hd.failed ? "glyph-fail" : "muted" }, String(hd.failed)),
                h("td",
                  h("span.m-cell-state", { class: r.experimentSafe ? "pass" : "fail" },
                    icon(r.experimentSafe ? "check" : "alert", 13),
                    r.experimentSafe ? "Clean" : "Leak detected")),
                h("td.text-2", { style: { maxWidth: "40ch" }, title: note }, note));
            })))))
      : h("div.empty",
        h("h2", "No runs yet"),
        h("p", "Completed runs and their results will appear here."),
        h("div", h("a.btn", { href: `#/app/${enc}` }, "Back to app"))));
}
