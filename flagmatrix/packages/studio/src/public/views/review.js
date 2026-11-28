// Review the generated versions before the first run.
import { h, clear, icon } from "../dom.js";
import { plural } from "../format.js";
import { flagsmithTrouble, stepper, flagsSection, segmentsSection, reductionLine, versionList, flowLine } from "./parts.js";

export async function reviewView(ctx, { id }) {
  const enc = encodeURIComponent(id);
  const root = h("div");
  let detail = await ctx.api(`/api/apps/${enc}`);
  let extra = { notes: [], warnings: [] };

  async function generate() {
    clear(root).append(h("div.meta-line-row", h("span.spinner"), h("span", "Reading your flags, segments and experiments from Flagsmith…")));
    try {
      detail = await ctx.api(`/api/apps/${enc}/matrix/generate`, { method: "POST", body: {} });
      extra = { notes: detail.notes ?? [], warnings: detail.warnings ?? [] };
    } catch (error) {
      clear(root).append(h("div.empty", h("h1", "Couldn't build the versions"), h("p", error.message),
        h("div", { style: { display: "flex", gap: "8px" } }, h("a.btn", { href: `#/app/${enc}/flow` }, "Edit the flow"), h("button.btn", { onclick: generate }, "Try again"))));
      return;
    }
    render();
  }
  if (!detail.matrix) return generate().then(() => root);

  function render() {
    const { plan } = detail;
    const run = h("button.btn.primary", { type: "button", onclick: async () => {
      run.disabled = true;
      try { await ctx.api(`/api/apps/${enc}/runs`, { method: "POST", body: {} }); ctx.go(`#/app/${enc}/run/live`); }
      catch (error) { ctx.toast(error.message); run.disabled = false; }
    } }, plan ? `Run ${plural(plan.count, "version")}` : "Run");

    let showAll = false;
    const listHost = h("div");
    const toggleBtn = plan ? h("button.btn.link-btn", { type: "button", "aria-expanded": "false", onclick: () => {
      showAll = !showAll;
      toggleBtn.setAttribute("aria-expanded", String(showAll));
      toggleBtn.textContent = showAll ? "Hide versions" : `See all ${plan.count}`;
      clear(listHost);
      if (showAll) listHost.append(versionList(plan));
    } }, `See all ${plan.count}`) : null;

    clear(root).append(
      h("div.page-head",
        h("div.page-head-main",
          h("h1", "Review what will be tested"),
          h("p.page-meta", "Built from your Flagsmith environment. Confirm the matrix below, then run it."),
          detail.flows.length ? flowLine(detail.flows[0].summary, detail.flows[0].label) : null),
        h("div.actions",
          h("a.btn", { href: `#/app/${enc}/flow` }, "Edit flow"),
          detail.app.managed ? null : h("button.btn.quiet", { type: "button", onclick: generate }, "Regenerate"),
          run)),
      h("div", { style: { marginTop: "20px" } }, stepper(4)),
      h("div.section-stack",
        plan
          ? h("div.notice.info", icon("info", 15), h("div.notice-title", reductionLine(plan)), h("div.notice-body", "Smart reduction keeps the fewest versions that still test every pair of settings together."))
          : h("div.notice.error", icon("cross", 15), h("div.notice-title", "No versions planned"), h("div.notice-body", detail.planError ?? "No versions could be planned.")),
        ...extra.notes.map((n) => h("div.notice.info", icon("info", 15), h("div.notice-title", "Note"), h("div.notice-body", n))),
        ...extra.warnings.map((w) => h("div.notice.warn", icon("alert", 15), h("div.notice-title", "Warning"), h("div.notice-body", w))),
        detail.catalogError ? h("div.notice.warn", icon("alert", 15), h("div.notice-title", flagsmithTrouble(detail.catalogError).title), h("div.notice-body", flagsmithTrouble(detail.catalogError).text)) : null,
        flagsSection(detail),
        segmentsSection(detail),
        plan ? h("section.section", h("div.section-head", h("h2", "Planned versions"), toggleBtn), listHost) : null));
  }
  render();
  return root;
}
