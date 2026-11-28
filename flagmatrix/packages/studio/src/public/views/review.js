// Review the generated versions before the first run.
import { h, clear } from "../dom.js";
import { plural } from "../format.js";
import { flagsmithTrouble, stepper, flagsSection, segmentsSection, experimentsSection, reductionLine, versionList } from "./parts.js";

export async function reviewView(ctx, { id }) {
  const enc = encodeURIComponent(id);
  const root = h("div");
  let detail = await ctx.api(`/api/apps/${enc}`);
  let extra = { notes: [], warnings: [] };

  async function generate() {
    clear(root).append(h("div.loading", h("span.spinner"), "Reading your flags, segments and experiments from Flagsmith"));
    try { detail = await ctx.api(`/api/apps/${enc}/matrix/generate`, { method: "POST", body: {} }); extra = { notes: detail.notes ?? [], warnings: detail.warnings ?? [] }; }
    catch (error) {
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
    clear(root).append(
      h("div.page-head", h("div", h("div.crumbs", h("a", { href: `#/app/${enc}` }, detail.app.name)), h("h1", "Review what will be tested"),
        h("p.sub", "This is built from your Flagsmith environment. Check that it matches how you think about your product, then run it."))),
      h("div", { style: { marginTop: "20px" } }, stepper(4)),
      h("div", { style: { display: "grid", gap: "32px", marginTop: "28px" } },
        plan ? h("div.banner.info", h("strong", reductionLine(plan))) : h("div.banner.error", detail.planError ?? "No versions could be planned."),
        ...extra.notes.map((n) => h("div.banner", n)), ...extra.warnings.map((w) => h("div.banner.warn", w)),
        detail.catalogError ? h("div.banner.warn", h("strong", flagsmithTrouble(detail.catalogError).title), flagsmithTrouble(detail.catalogError).text) : null,
        detail.flows.length ? h("section.section", h("h2", "Flow"), h("p.flow-line", { style: { marginTop: "10px" } }, detail.flows[0].summary)) : null,
        flagsSection(detail), segmentsSection(detail), experimentsSection(detail),
        plan ? h("details.disclosure", h("summary", `All ${plural(plan.count, "version")}`), h("div.body", versionList(plan))) : null,
        h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } }, run,
          h("a.btn", { href: `#/app/${enc}/flow` }, "Edit the flow"),
          detail.app.managed ? null : h("button.btn.quiet", { type: "button", onclick: generate }, "Regenerate from Flagsmith"))));
  }
  render();
  return root;
}
