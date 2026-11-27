// First run: connect Flagsmith, pick project + environment, say where the app lives.
import { h, clear, icon } from "../dom.js";
import { stepper } from "./parts.js";

export async function setupView(ctx) {
  const root = h("div");
  const wiz = { stage: "connect", project: null, environment: null, name: "", url: "", publicUrl: "", integration: "browser", projects: null, environments: null };
  const body = h("div");
  root.append(
    h("div.page-head", h("div", h("h1", "Set up an app"),
      h("p.sub", "FlagMatrix opens your app once for every combination of flags your visitors can get, runs a flow through each, and shows you what breaks."))),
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

  async function renderConnect(force) {
    clear(body).append(h("div.loading", h("span.spinner"), "Checking Flagsmith"));
    const s = force ? await ctx.refresh() : await ctx.refresh();
    const f = s.flagsmith;
    clear(body);
    if (f.status === "ok") {
      body.append(h("div.form",
        h("div.banner.ok", h("strong", "Connected to Flagsmith"), h("span", `${f.apiUrl}${f.organisations?.length ? `, organisation ${f.organisations.join(", ")}` : ""}`)),
        s.shim.ok ? h("div.banner.ok", h("strong", "Safe shim is running"), h("span.muted", s.shim.url))
          : h("div.banner.warn", h("strong", "The safe shim isn't reachable yet"), h("span", `FlagMatrix looked for it at ${s.shim.url}. You can keep going; runs need it. If you use the single FlagMatrix container it starts automatically.`)),
        h("div", h("button.btn.primary", { type: "button", onclick: () => setStage("project") }, "Continue"))));
      return;
    }
    const compose = (token) => h("pre.code", { tabindex: "0" },
      `flagmatrix:\n  environment:\n    FLAGSMITH_API_URL: ${f.apiUrl}\n    ${token}`);
    if (f.status === "missing_token") {
      body.append(h("div.form",
        h("div.banner.warn", h("strong", "FlagMatrix needs a Flagsmith admin token"),
          h("span", "It reads your flags, segments and experiments through Flagsmith's admin API. No token is set yet.")),
        h("div.field", h("div.label", "1. Create a token"), h("p.hint", "In Flagsmith open Organisation settings, then API keys, and create a key. Copy it.")),
        h("div.field", h("div.label", "2. Give it to FlagMatrix"), h("p.hint", "Set one of these on the FlagMatrix service and restart it:"),
          h("pre.code", { tabindex: "0" }, `FLAGSMITH_ADMIN_TOKEN: <your key>\n# or keep it out of the compose file:\nFLAGSMITH_ADMIN_TOKEN_FILE: /run/secrets/flagsmith_admin_token`),
          h("p.hint", ["Flagsmith address in use: ", h("code", f.apiUrl), ". Change it with ", h("code", "FLAGSMITH_API_URL"), " if that is wrong."])),
        h("div", h("button.btn.primary", { type: "button", onclick: () => renderConnect(true) }, "Check again"))));
      return;
    }
    const unauthorized = f.status === "unauthorized";
    body.append(h("div.form",
      h("div.banner.error", h("strong", unauthorized ? "Flagsmith rejected the token" : `Can't reach Flagsmith at ${f.apiUrl}`),
        h("span", unauthorized ? f.message : "Check that it is running and that the address is right."),
        !unauthorized && f.detail ? h("span.muted.small.mono", f.detail) : null),
      unauthorized
        ? h("div.field", h("p.hint", "Check that the token is an Organisation API key (or a user token) that is still active, then update FLAGSMITH_ADMIN_TOKEN and restart FlagMatrix."))
        : h("div.field", h("div.label", "What to check"),
          h("p.hint", ["From inside the FlagMatrix container, ", h("code", "localhost"), " is the container itself. In docker compose use the service name, for example:"]),
          h("pre.code", { tabindex: "0" }, "FLAGSMITH_API_URL: http://flagsmith:8000/api/v1")),
      h("div", h("button.btn.primary", { type: "button", onclick: () => renderConnect(true) }, "Check again"))));
  }

  async function renderProject() {
    clear(body).append(h("div.loading", h("span.spinner"), "Reading your Flagsmith projects"));
    try {
      wiz.projects ??= (await ctx.api("/api/flagsmith/projects")).projects;
    } catch (error) { clear(body).append(h("div.banner.error", h("strong", "Couldn't list projects"), error.message), h("p", h("button.btn", { onclick: () => setStage("connect") }, "Back"))); return; }
    clear(body);
    if (!wiz.projects.length) { body.append(h("div.banner.warn", h("strong", "This token can't see any projects"), "Create a project in Flagsmith, or use a token from the right organisation.")); return; }
    const envHost = h("div.choice-list");
    const cont = h("button.btn.primary", { type: "button", disabled: true, onclick: () => { wiz.name ||= wiz.project.name; setStage("url"); } }, "Continue");
    async function loadEnvs() {
      clear(envHost).append(h("div.loading", h("span.spinner"), "Loading environments"));
      try { wiz.environments = (await ctx.api(`/api/flagsmith/projects/${wiz.project.id}/environments`)).environments; }
      catch (error) { clear(envHost).append(h("div.banner.error", error.message)); return; }
      clear(envHost);
      if (!wiz.environments.length) envHost.append(h("p.muted", "This project has no environments."));
      if (wiz.environments.length === 1 && !wiz.environment) wiz.environment = wiz.environments[0];
      for (const env of wiz.environments) {
        envHost.append(h("label.choice", h("input", { type: "radio", name: "env", checked: wiz.environment?.id === env.id, onchange: () => { wiz.environment = env; cont.disabled = false; } }),
          h("span", h("div.t", env.name), h("div.d.mono", `Client key ${env.apiKey}`))));
      }
      cont.disabled = !wiz.environment;
    }
    const projectChoices = wiz.projects.map((p) => h("label.choice", h("input", { type: "radio", name: "project", checked: wiz.project?.id === p.id, onchange: () => { wiz.project = p; wiz.environment = null; cont.disabled = true; loadEnvs(); } }),
      h("span", h("div.t", p.name))));
    body.append(h("div.form",
      h("div.field", h("div.label", "Flagsmith project"), h("div.choice-list", projectChoices)),
      h("div.field", h("div.label", "Environment"), h("p.hint", "Test against the environment your app reads flags from while you develop. FlagMatrix only reads it; it never changes your flags."), envHost),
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
        ? h("div.field", h("p.hint", "Your server's Flagsmith SDK should call the FlagMatrix shim instead of Flagsmith, and use the visitor identity FlagMatrix hands it while testing. Production is unaffected."),
          h("pre.code", { tabindex: "0" }, `FLAGSMITH_API_URL = ${shim}/api/v1/      # how your app reaches the shim\n# FlagMatrix sets a cookie  fm_slot=slot_3  on each test visit.\n# When it is present, identify the visitor as:\n#   fm:<slot>:<user id>      e.g.  fm:slot_3:user42`),
          h("p.hint", ["The shim then swaps in the traits and flags for that version and drops events. Details are in the integration notes under ", h("em", "Technical details"), " on the app page."]))
        : h("p.hint", "Nothing to change. FlagMatrix intercepts your page's calls to Flagsmith while a test browser is open, and routes them through the shim."));
    };
    const choice = (value, title, desc) => h("label.choice", h("input", { type: "radio", name: "integration", value, checked: wiz.integration === value, onchange: () => { wiz.integration = value; showHelp(); } }), h("span", h("div.t", title), h("div.d", desc)));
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
      } catch (error) { err.append(h("div.banner.error", { role: "alert" }, error.message)); submit.disabled = false; }
    } }, "Create app and continue");
    body.append(h("div.form",
      h("div.field", h("label", { for: "app-name" }, "App name"), name),
      h("div.field", h("label", { for: "app-url" }, "App address"), url, h("p.hint", ["Where FlagMatrix's own browser opens your app. Inside docker compose that is usually the service name, like ", h("code", "http://shop:3000"), ", not localhost."])),
      h("div.field", h("label", { for: "app-public" }, "Address you open in your own browser (optional)"), pub, h("p.hint", "Only used for the Open app link.")),
      h("div.field", h("div.label", "How does your app get its flags?"),
        h("div.choice-list", choice("browser", "In the browser only", "The page calls Flagsmith directly with the JavaScript SDK."),
          choice("server", "On the server", "Server-side rendering or an API calls Flagsmith with a server SDK.")),
        help),
      err,
      h("div", { style: { display: "flex", gap: "8px" } }, h("button.btn", { type: "button", onclick: () => setStage("project") }, "Back"), submit)));
  }

  render();
  return root;
}
