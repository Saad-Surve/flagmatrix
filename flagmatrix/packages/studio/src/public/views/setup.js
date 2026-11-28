// First run: connect Flagsmith, pick project + environment, say where the app lives.
import { h, clear, icon } from "../dom.js";
import { stepper } from "./parts.js";

export async function setupView(ctx) {
  const root = h("div");
  const wiz = { stage: "connect", project: null, environment: null, name: "", url: "", publicUrl: "", integration: "browser", projects: null, environments: null };
  const body = h("div");
  root.append(
    h("div.page-head", h("div.page-head-main",
      h("h1", "Set up an app"),
      h("p.page-meta", "FlagMatrix tests each combination of flags and customer segments against your app and surfaces regressions before visitors hit them."))),
    h("div", { style: { marginTop: "20px" } }, stepper(0)),
    body);
  const stepperHost = root.querySelector(".stepper").parentElement;
  const setStage = (stage) => { wiz.stage = stage; clear(stepperHost).append(stepper({ connect: 0, project: 1, url: 2 }[stage])); render(); };

  async function render() {
    clear(body);
    body.style.marginTop = "28px";
    if (wiz.stage === "connect") return renderConnect();
    if (wiz.stage === "project") return renderProject();
    return renderUrl();
  }

  async function renderConnect() {
    clear(body).append(h("div.meta-line-row", h("span.spinner"), h("span", "Checking Flagsmith connection…")));
    const s = await ctx.refresh();
    const f = s.flagsmith;
    clear(body);
    if (f.status === "ok") {
      body.append(h("div.form",
        h("div.notice.ok", icon("check", 15), h("div.notice-title", "Connected to Flagsmith"), h("div.notice-body", `${f.apiUrl}${f.organisations?.length ? ` · organisation ${f.organisations.join(", ")}` : ""}`)),
        s.shim.ok
          ? h("div.notice.ok", icon("shield", 15), h("div.notice-title", "Safe shim is running"), h("div.notice-body", h("code", s.shim.url)))
          : h("div.notice.warn", icon("alert", 15), h("div.notice-title", "Safe shim isn't reachable yet"), h("div.notice-body", `Looked for it at ${s.shim.url}. You can continue; runs require the shim.`)),
        h("div", h("button.btn.primary", { type: "button", onclick: () => setStage("project") }, "Continue"))));
      return;
    }
    if (f.status === "missing_token") {
      body.append(h("div.form",
        h("div.notice.warn", icon("alert", 15), h("div.notice-title", "FlagMatrix needs a Flagsmith admin token"),
          h("div.notice-body", "It reads your flags, segments and experiments through Flagsmith's admin API. No token is set yet.")),
        h("div.field", h("div.label", "1. Create an API key"), h("p.hint", "In Flagsmith open Organisation settings, then API keys, and create a key.")),
        h("div.field", h("div.label", "2. Pass it to FlagMatrix"), h("p.hint", "Set one of these on the FlagMatrix service and restart it:"),
          h("pre.code", { tabindex: "0" }, `FLAGSMITH_ADMIN_TOKEN: <your key>\n# or keep it out of the compose file:\nFLAGSMITH_ADMIN_TOKEN_FILE: /run/secrets/flagsmith_admin_token`),
          h("p.hint", ["Flagsmith address in use: ", h("code", f.apiUrl), ". Change it with ", h("code", "FLAGSMITH_API_URL"), " if needed."])),
        h("div", h("button.btn.primary", { type: "button", onclick: () => renderConnect() }, "Check again"))));
      return;
    }
    const unauthorized = f.status === "unauthorized";
    body.append(h("div.form",
      h("div.notice.error", icon("cross", 15),
        h("div.notice-title", unauthorized ? "Flagsmith rejected the token" : `Can't reach Flagsmith at ${f.apiUrl}`),
        h("div.notice-body", unauthorized ? f.message : "Check that it is running and that the address is right.",
          !unauthorized && f.detail ? h("div.xs.muted.mono", { style: { marginTop: "4px" } }, f.detail) : null)),
      unauthorized
        ? h("div.field", h("p.hint", "Check that the token is an active Organisation API key (or user token), update FLAGSMITH_ADMIN_TOKEN, and restart FlagMatrix."))
        : h("div.field", h("div.label", "What to check"),
          h("p.hint", ["From inside the FlagMatrix container, ", h("code", "localhost"), " refers to the container itself. In docker compose use the service name:"]),
          h("pre.code", { tabindex: "0" }, "FLAGSMITH_API_URL: http://flagsmith:8000/api/v1")),
      h("div", h("button.btn.primary", { type: "button", onclick: () => renderConnect() }, "Check again"))));
  }

  async function renderProject() {
    clear(body).append(h("div.meta-line-row", h("span.spinner"), h("span", "Reading Flagsmith projects…")));
    try {
      wiz.projects ??= (await ctx.api("/api/flagsmith/projects")).projects;
    } catch (error) {
      clear(body).append(h("div.notice.error", icon("cross", 15), h("div.notice-title", "Couldn't list projects"), h("div.notice-body", error.message)),
        h("div", { style: { marginTop: "16px" } }, h("button.btn", { onclick: () => setStage("connect") }, "Back")));
      return;
    }
    clear(body);
    if (!wiz.projects.length) {
      body.append(h("div.notice.warn", icon("alert", 15), h("div.notice-title", "This token can't see any projects"), h("div.notice-body", "Create a project in Flagsmith, or use a token from the right organisation.")));
      return;
    }
    const envHost = h("div.choice-list");
    const cont = h("button.btn.primary", { type: "button", disabled: true, onclick: () => { wiz.name ||= wiz.project.name; setStage("url"); } }, "Continue");
    async function loadEnvs() {
      clear(envHost).append(h("div.meta-line-row", h("span.spinner"), h("span", "Loading environments…")));
      try { wiz.environments = (await ctx.api(`/api/flagsmith/projects/${wiz.project.id}/environments`)).environments; }
      catch (error) { clear(envHost).append(h("div.notice.error", icon("cross", 15), h("div.notice-title", "Error"), h("div.notice-body", error.message))); return; }
      clear(envHost);
      if (!wiz.environments.length) envHost.append(h("p.muted.small", "This project has no environments."));
      if (wiz.environments.length === 1 && !wiz.environment) wiz.environment = wiz.environments[0];
      for (const env of wiz.environments) {
        envHost.append(h("label.choice",
          h("input", { type: "radio", name: "env", checked: wiz.environment?.id === env.id, onchange: () => { wiz.environment = env; cont.disabled = false; } }),
          h("span", h("div.t", env.name), h("div.d.mono", `Client key ${env.apiKey}`))));
      }
      cont.disabled = !wiz.environment;
    }
    const projectChoices = wiz.projects.map((p) => h("label.choice",
      h("input", { type: "radio", name: "project", checked: wiz.project?.id === p.id, onchange: () => { wiz.project = p; wiz.environment = null; cont.disabled = true; loadEnvs(); } }),
      h("span", h("div.t", p.name))));
    body.append(h("div.form",
      h("div.field", h("div.label", "Flagsmith project"), h("div.choice-list", projectChoices)),
      h("div.field", h("div.label", "Environment"), h("p.hint", "FlagMatrix only reads this environment; it never modifies your flags."), envHost),
      h("div", { style: { display: "flex", gap: "8px" } }, h("button.btn", { type: "button", onclick: () => setStage("connect") }, "Back"), cont)));
    if (wiz.project) loadEnvs();
    else if (wiz.projects.length === 1) { wiz.project = wiz.projects[0]; projectChoices[0].querySelector("input").checked = true; loadEnvs(); }
  }

  function renderUrl() {
    const shim = ctx.state.setup?.shim?.url ?? "http://localhost:4001";
    const err = h("div");
    const name = h("input", { type: "text", id: "app-name", value: wiz.name, oninput: (e) => (wiz.name = e.target.value) });
    const url = h("input", { type: "url", id: "app-url", placeholder: "http://shop:3000", value: wiz.url, oninput: (e) => (wiz.url = e.target.value), autocomplete: "off", spellcheck: "false" });
    const pub = h("input", { type: "url", id: "app-public", placeholder: "http://localhost:3000", value: wiz.publicUrl, oninput: (e) => (wiz.publicUrl = e.target.value), autocomplete: "off", spellcheck: "false" });
    const help = h("div");
    const showHelp = () => {
      clear(help);
      help.append(wiz.integration === "server"
        ? h("div.field", h("p.hint", "Point your server's Flagsmith SDK at the FlagMatrix shim and pass the visitor identity from the fm_slot cookie while testing."),
          h("pre.code", { tabindex: "0" }, `FLAGSMITH_API_URL = ${shim}/api/v1/\n# FlagMatrix sets a cookie  fm_slot=slot_3  on each test visit.\n# When present, identify the visitor as:  fm:<slot>:<user id>`))
        : h("p.hint", "No code changes required. FlagMatrix intercepts browser calls to Flagsmith during test runs and routes them through the shim."));
    };
    const choice = (value, title, desc) => h("label.choice",
      h("input", { type: "radio", name: "integration", value, checked: wiz.integration === value, onchange: () => { wiz.integration = value; showHelp(); } }),
      h("span", h("div.t", title), h("div.d", desc)));
    showHelp();
    const submit = h("button.btn.primary", { type: "button", onclick: async () => {
      clear(err);
      submit.disabled = true;
      try {
        const detail = await ctx.api("/api/apps", { method: "POST", body: {
          name: wiz.name, url: wiz.url, publicUrl: wiz.publicUrl || undefined, integration: wiz.integration,
          flagsmith: { projectId: wiz.project.id, projectName: wiz.project.name, environmentId: wiz.environment.id, environmentName: wiz.environment.name, environmentKey: wiz.environment.apiKey },
        } });
        await ctx.refresh();
        ctx.go(`#/app/${encodeURIComponent(detail.app.id)}/flow`);
      } catch (error) {
        err.append(h("div.notice.error", { role: "alert" }, icon("cross", 15), h("div.notice-title", "Couldn't create app"), h("div.notice-body", error.message)));
        submit.disabled = false;
      }
    } }, "Create app and continue");

    body.append(h("div.form",
      h("div.field", h("label", { for: "app-name" }, "App name"), name),
      h("div.field", h("label", { for: "app-url" }, "App address"), url, h("p.hint", ["Where FlagMatrix's browser opens your app (in docker compose, use the service name like ", h("code", "http://shop:3000"), ")."])),
      h("div.field", h("label", { for: "app-public" }, "Browser link address (optional)"), pub, h("p.hint", "Used for the Open app link.")),
      h("div.field", h("div.label", "How does your app read flags?"),
        h("div.choice-list",
          choice("browser", "In the browser only", "The page calls Flagsmith directly with the JavaScript SDK."),
          choice("server", "On the server", "Server-side rendering or an API calls Flagsmith with a server SDK.")),
        help),
      err,
      h("div", { style: { display: "flex", gap: "8px" } }, h("button.btn", { type: "button", onclick: () => setStage("project") }, "Back"), submit)));
  }

  render();
  return root;
}
