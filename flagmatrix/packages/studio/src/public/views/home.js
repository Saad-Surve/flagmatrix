// App home: compact header with flow steps, latest run summary, clean tables, and Run button.
import { h, clear, icon } from "../dom.js";
import { ago, headline, plural, formatDate } from "../format.js";
import { failureList, flagsmithTrouble, flagsSection, segmentsSection, reductionLine, versionList, techDetails, flowLine } from "./parts.js";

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

  const primaryFlow = detail.flows[0];
  const head = h("div.page-head",
    h("div.page-head-main",
      h("h1", app.name),
      h("div.page-meta",
        app.managed ? h("span", "Managed in ", h("code", "flagmatrix.yml")) : null,
        h("span", `${app.flagsmith.environmentName ? `${app.flagsmith.environmentName} environment` : "Flagsmith environment"}${app.flagsmith.projectName ? ` · ${app.flagsmith.projectName}` : ""}`),
        app.publicUrl ? h("a", { href: app.publicUrl, target: "_blank", rel: "noreferrer" }, "Open app ", icon("external", 12)) : null),
      primaryFlow ? flowLine(primaryFlow.summary, primaryFlow.label) : null),
    h("div.actions",
      detail.matrix && !app.managed ? h("a.btn", { href: `#/app/${enc}/flow` }, "Edit flow") : null,
      runBtn));

  const out = h("div", head);
  const stack = h("div.section-stack");
  out.append(stack);

  if (detail.catalogError) {
    const t = flagsmithTrouble(detail.catalogError);
    stack.append(h("div.notice.warn", { role: "status" }, icon("alert", 15), h("div.notice-title", t.title), h("div.notice-body", t.text, t.text !== detail.catalogError ? h("div.xs.muted", { style: { marginTop: "4px" } }, detail.catalogError) : null)));
  }

  if (runningNow) {
    stack.append(h("div.notice.info", h("span.spinner"), h("div.notice-title", "A run is in progress"), h("div.notice-body", h("a", { href: `#/app/${enc}/run/live` }, "Watch it live"))));
  }

  if (!detail.flows.length) {
    stack.append(h("div.empty", h("h2", "Next: describe what a visitor does"), h("p", "FlagMatrix needs one flow to replay, for example adding an item to the basket and placing an order."), h("div", h("a.btn.primary", { href: `#/app/${enc}/flow` }, "Describe the flow"))));
    return out;
  }
  if (!detail.matrix) {
    stack.append(h("div.empty", h("h2", "Next: build the versions"), h("p", "FlagMatrix will read your flags, segments and experiments from Flagsmith and work out which combinations to test."), h("div", h("a.btn.primary", { href: `#/app/${enc}/review` }, "Build and review versions"))));
    return out;
  }

  if (latest) {
    const hd = headline(latest.summary);
    const bad = hd.failed;
    stack.append(h("div.latest-strip",
      h("div.latest-top",
        h("div.latest-counts",
          icon(bad ? "cross" : "check", 15),
          h("span", "Latest run:"),
          h("span.tabular", plural(hd.total, "version")),
          h("span.count-sep", "·"),
          h("span.tabular.glyph-pass", `${hd.passed} passed`),
          bad ? [h("span.count-sep", "·"), h("span.tabular.glyph-fail", `${bad} failed`)] : null,
          h("span.count-sep", "·"),
          h("span.muted", { title: formatDate(latest.startedAt) }, ago(latest.startedAt))),
        h("div.latest-links",
          h("a", { href: `#/app/${enc}/run/${encodeURIComponent(latest.runId)}` }, "View matrix"),
          h("a.text-2", { href: `#/app/${enc}/history` }, "History"))),
      failureList(latest, 3)));
  } else {
    stack.append(h("div.notice.info", icon("info", 15), h("div.notice-title", "No runs yet"), h("div.notice-body", "Run the versions above to test every variant and customer profile.")));
  }

  for (const s of [flagsSection(detail), segmentsSection(detail)]) if (s) stack.append(s);

  if (plan) {
    let expanded = false;
    const listHost = h("div");
    const toggleBtn = h("button.btn.link-btn", { type: "button", "aria-expanded": "false", onclick: () => {
      expanded = !expanded;
      toggleBtn.setAttribute("aria-expanded", String(expanded));
      toggleBtn.textContent = expanded ? "Hide versions" : `See all ${plan.count}`;
      clear(listHost);
      if (expanded) listHost.append(versionList(plan));
    } }, `See all ${plan.count}`);
    stack.append(h("section.section",
      h("div.section-head", h("h2", "Versions"), toggleBtn),
      h("p.section-lede", reductionLine(plan)),
      listHost));
  }

  // Live re-run on flag change
  const hook = h("div");
  const wh = detail.webhook;
  const showHook = (msg) => {
    clear(hook);
    const on = wh.registered || msg === "ok";
    hook.append(h("div", { style: { display: "grid", gap: "10px", justifyItems: "start" } },
      on ? h("div.meta-line-row.ok", icon("check", 14), h("span", "On — FlagMatrix re-runs this app a few seconds after a flag changes in Flagsmith."))
        : wh.existsInFlagsmith ? h("p.small.text-2", "Flagsmith has a webhook for this address, but it is switched off or unverified. Reconnect to enable it.")
        : h("p.small.text-2", "Re-run automatically a few seconds after someone changes a flag in Flagsmith."),
      !wh.publicUrlConfigured && !on ? h("div.notice.warn", icon("alert", 15), h("div.notice-title", "Public URL not configured"), h("div.notice-body", "Set FLAGMATRIX_PUBLIC_URL to the address Flagsmith can reach FlagMatrix at, then restart.")) : null,
      msg && msg !== "ok" ? h("div.notice.warn", { role: "alert" }, icon("alert", 15), h("div.notice-title", "Couldn't register webhook"), h("div.notice-body", msg)) : null,
      on ? null : h("button.btn.sm", { type: "button", disabled: !wh.publicUrlConfigured, onclick: async (e) => {
        e.target.disabled = true;
        try { await ctx.api(`/api/apps/${enc}/webhook`, { method: "POST", body: {} }); wh.registered = true; ctx.toast("Flagsmith will now tell FlagMatrix about changes."); showHook("ok"); }
        catch (error) { showHook(error.message); }
      } }, wh.existsInFlagsmith ? "Reconnect" : "Turn on")));
  };
  showHook();
  stack.append(h("section.section", h("h2", "Re-run when a flag changes"), hook));

  stack.append(techDetails([
    h("div.kv",
      h("span.muted", "App id"), h("code", app.id),
      h("span.muted", "Address FlagMatrix opens"), h("code", app.url),
      h("span.muted", "Flagsmith environment key"), h("code", detail.environment?.key ?? "unknown"),
      h("span.muted", "Defined in"), app.managed ? "flagmatrix.yml" : "Studio"),
    h("p.xs.muted", "Server-side apps: point the Flagsmith SDK at the FlagMatrix shim and identify test visitors as fm:<slot>:<user>, where <slot> comes from the fm_slot cookie."),
    detail.matrix ? h("details", h("summary.small", "matrix.json"), h("pre.code", { tabindex: "0" }, JSON.stringify(detail.matrix, null, 2))) : null,
    app.managed ? null : h("div", h("button.btn.sm", { type: "button", onclick: async () => {
      if (!confirm(`Remove ${app.name} from FlagMatrix? Run history is kept on disk but will no longer be listed.`)) return;
      await ctx.api(`/api/apps/${enc}`, { method: "DELETE" }); await ctx.refresh(); ctx.go("#/");
    } }, "Remove this app")),
  ]));
  return out;
}
