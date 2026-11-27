// App home: what will be tested, the latest result, and the Run button.
import { h, clear, icon } from "../dom.js";
import { ago, headline, plural, formatDate } from "../format.js";
import { failureList, flagsmithTrouble, flagsSection, segmentsSection, experimentsSection, reductionLine, versionList, techDetails } from "./parts.js";

export async function homeView(ctx, { id }) {
  const enc = encodeURIComponent(id);
  const detail = await ctx.api(`/api/apps/${enc}`);
  const { app, plan } = detail;
  const latest = app.latestRun;
  const live = ctx.state.live;
  const runningNow = app.running || (live && live.appId === id && !live.report && !live.error);

  const runBtn = h("button.btn.primary", { type: "button", disabled: !detail.matrix || runningNow, onclick: async () => {
    runBtn.disabled = true;
    try { await ctx.api(`/api/apps/${enc}/runs`, { method: "POST", body: {} }); ctx.go(`#/app/${enc}/run/live`); }
    catch (error) { ctx.toast(error.message); runBtn.disabled = false; }
  } }, plan ? `Run ${plural(plan.count, "version")}` : "Run");

  const head = h("div.page-head",
    h("div", h("h1", app.name),
      h("p.sub", app.managed ? h("span", "Managed in ", h("code", "flagmatrix.yml"), ". ") : null,
        `Tests ${app.flagsmith.environmentName ? `the ${app.flagsmith.environmentName} environment` : "your Flagsmith environment"}`, app.flagsmith.projectName ? ` of ${app.flagsmith.projectName}` : "", ".",
        app.publicUrl ? [" ", h("a", { href: app.publicUrl, target: "_blank", rel: "noreferrer" }, "Open app")] : null)),
    h("div.actions", runBtn, detail.matrix && !app.managed ? h("a.btn", { href: `#/app/${enc}/flow` }, "Edit flow") : null));

  const out = h("div", head);
  const stack = h("div", { style: { display: "grid", gap: "36px", marginTop: "28px" } });
  out.append(stack);

  if (detail.catalogError) {
    const t = flagsmithTrouble(detail.catalogError);
    stack.append(h("div.banner.warn", { role: "status" }, h("strong", t.title), t.text, t.text !== detail.catalogError ? h("span.muted.small", detail.catalogError) : null));
  }

  if (runningNow) {
    stack.append(h("div.banner.info", h("strong", h("span.spinner"), " A run is in progress"), h("a", { href: `#/app/${enc}/run/live` }, "Watch it live")));
  }

  if (!detail.flows.length) {
    stack.append(h("div.empty", h("h1", "Next: describe what a visitor does"), h("p", "FlagMatrix needs one flow to replay, for example adding an item to the basket and placing an order."), h("div", h("a.btn.primary", { href: `#/app/${enc}/flow` }, "Describe the flow"))));
    return out;
  }
  if (!detail.matrix) {
    stack.append(h("div.empty", h("h1", "Next: build the versions"), h("p", "FlagMatrix will read your flags, segments and experiments from Flagsmith and work out which combinations to test."), h("div", h("a.btn.primary", { href: `#/app/${enc}/review` }, "Build and review versions"))));
    return out;
  }

  if (latest) {
    const hd = headline(latest.summary);
    stack.append(h("section.section.result-head", h("h2", "Latest result"),
      h("div.headline", h(`span.${hd.tone}`, hd.text), h("span.muted.small", { style: { fontWeight: 400 } }, `${formatDate(latest.startedAt)}, ${ago(latest.startedAt)}`)),
      failureList(latest),
      h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } },
        h("a.btn", { href: `#/app/${enc}/run/${encodeURIComponent(latest.runId)}` }, "See the versions"),
        h("a.btn.quiet", { href: `#/app/${enc}/history` }, "History"))));
  } else {
    stack.append(h("div.banner.info", h("strong", "Nothing has run yet"), "Press the button above to try every version of your flow."));
  }

  if (detail.flows.length) {
    stack.append(h("section.section", h("h2", "Flow"),
      h("div.lines", detail.flows.map((f) => h("div", h("div.flag-name", f.label), h("div.flow-line", { style: { marginTop: "4px" } }, f.summary), f.description ? h("div.muted.small", f.description) : null)))));
  }
  if (plan) stack.append(h("section.section", h("h2", "Versions"), h("p.lede", reductionLine(plan)), h("details.disclosure", h("summary", "See every version in words"), h("div.body", versionList(plan)))));
  for (const s of [flagsSection(detail), segmentsSection(detail), experimentsSection(detail)]) if (s) stack.append(s);

  // live re-run: what Flagsmith says (checked on load), with a one-click way to turn it on or reconnect it
  const hook = h("div");
  const wh = detail.webhook;
  const showHook = (msg) => {
    clear(hook);
    const on = wh.registered || msg === "ok";
    hook.append(h("div", { style: { display: "grid", gap: "10px", justifyItems: "start" } },
      on ? h("p", h("span.chip.pass", "On"), " FlagMatrix re-runs this app a few seconds after a flag changes in Flagsmith.")
        : wh.existsInFlagsmith ? h("p.muted", "Flagsmith has a notification set up for this address, but it is switched off or FlagMatrix cannot confirm it. Reconnect to turn it on again.")
        : h("p.muted", "Re-run automatically a few seconds after someone changes a flag, so a broken rollout is caught immediately."),
      !wh.publicUrlConfigured && !on ? h("div.banner.warn", "FlagMatrix doesn't know its own address yet. Set FLAGMATRIX_PUBLIC_URL to the address Flagsmith can reach it at, then restart.") : null,
      msg && msg !== "ok" ? h("div.banner.warn", { role: "alert" }, msg) : null,
      on ? null : h("button.btn.small", { type: "button", disabled: !wh.publicUrlConfigured, onclick: async (e) => {
        e.target.disabled = true;
        try { await ctx.api(`/api/apps/${enc}/webhook`, { method: "POST", body: {} }); wh.registered = true; ctx.toast("Flagsmith will now tell FlagMatrix about changes."); showHook("ok"); }
        catch (error) { showHook(error.message); }
      } }, wh.existsInFlagsmith ? "Reconnect" : "Turn on")));
  };
  showHook();
  stack.append(h("section.section", h("h2", "Re-run when a flag changes"), hook));

  stack.append(techDetails([
    h("div.kv", h("span.muted", "App id"), h("code", app.id), h("span.muted", "Address FlagMatrix opens"), h("code", app.url),
      h("span.muted", "Flagsmith environment key"), h("code", detail.environment?.key ?? "unknown"), h("span.muted", "Defined in"), app.managed ? "flagmatrix.yml" : "the Studio"),
    h("p.muted.small", "Server-side apps: point the Flagsmith SDK at the FlagMatrix shim and identify test visitors as fm:<slot>:<user>, where <slot> comes from the fm_slot cookie."),
    detail.matrix ? h("details", h("summary.small", "matrix.json"), h("pre.code", { tabindex: "0" }, JSON.stringify(detail.matrix, null, 2))) : null,
    app.managed ? null : h("div", h("button.btn.small", { type: "button", onclick: async () => {
      if (!confirm(`Remove ${app.name} from FlagMatrix? Run history is kept on disk but will no longer be listed.`)) return;
      await ctx.api(`/api/apps/${enc}`, { method: "DELETE" }); await ctx.refresh(); ctx.go("#/");
    } }, "Remove this app")),
  ]));
  return out;
}
