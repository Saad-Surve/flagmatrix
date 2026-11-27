import { SHIM_HEALTH_PATH } from "@flagmatrix/contracts";
import { ConfigError, FlagsmithAdmin, loadConfig, openBrowser, type ResolvedConfig } from "@flagmatrix/runner";
import { parseArgs } from "./args.js";
import { adminConfig } from "./context.js";
import { DOCTOR_HELP } from "./help.js";
import { message, Output } from "./output.js";

interface Check { name: string; ok: boolean; message: string }

export async function doctorCommand(args: string[], json: boolean, configPath?: string): Promise<number> {
  const parsed = parseArgs(args, { "shim-url": "string", "skip-browser": "boolean" });
  if (parsed.flags.has("help")) { console.log(DOCTOR_HELP); return 0; }
  const out = new Output(json);
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, text: string): void => {
    checks.push({ name, ok, message: text });
    out.log(`${ok ? "✓" : "✗"} ${name}: ${text}`);
  };

  let config: ResolvedConfig;
  try {
    config = await loadConfig({ ...(configPath ? { path: configPath } : {}) });
    add("config", true, config.configPath ? `${config.configPath} (${config.apps.length} app${config.apps.length === 1 ? "" : "s"})` : "no flagmatrix.yml found; using environment variables and defaults");
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    for (const issue of error.issues) add("config", false, issue);
    out.result({ ok: false, exitCode: 2, checks });
    return 2;
  }

  // Flagsmith
  const admin = adminConfig(config);
  if (!admin) {
    add("flagsmith token", false, "no admin token. Set FLAGSMITH_ADMIN_TOKEN or FLAGSMITH_ADMIN_TOKEN_FILE (Flagsmith: Account > Keys, or an Organisation API key).");
  } else {
    const client = new FlagsmithAdmin(admin);
    const result = await client.check();
    if (result.ok) {
      add("flagsmith", true, `${client.baseUrl} reachable, token accepted (${result.organisations.map((o) => o.name).join(", ") || "no organisations"})`);
      for (const app of config.apps) {
        try {
          const env = await client.resolveEnvironment(app.flagsmith.project || app.flagsmith.environment || app.flagsmith.environmentKey ? app.flagsmith : {});
          add(`app ${app.id}`, true, `Flagsmith environment "${env.name}"${env.projectName ? ` in "${env.projectName}"` : ""}`);
        } catch (error) {
          add(`app ${app.id}`, false, message(error));
        }
      }
    } else add("flagsmith", false, result.message);
  }
  for (const app of config.apps) {
    try {
      await fetch(app.url, { signal: AbortSignal.timeout(5000) });
      add(`app ${app.id} url`, true, `${app.url} responds`);
    } catch (error) {
      add(`app ${app.id} url`, false, `${app.url} is not reachable from here (${message(error)})`);
    }
  }

  // Safe Shim
  const shimUrl = parsed.strings["shim-url"] ?? config.shimUrl;
  try {
    const response = await fetch(`${shimUrl.replace(/\/+$/, "")}${SHIM_HEALTH_PATH}`, { signal: AbortSignal.timeout(5000) });
    add("safe shim", response.ok, response.ok ? `${shimUrl} healthy` : `${shimUrl} answered HTTP ${response.status}`);
  } catch (error) {
    add("safe shim", false, `${shimUrl} is not reachable (${message(error)}). Start the FlagMatrix container, or set FLAGMATRIX_SHIM_URL.`);
  }

  // Browser
  if (!parsed.flags.has("skip-browser")) {
    try {
      const browser = await openBrowser({
        chromiumPath: config.runner.chromiumPath, browserWsEndpoint: config.runner.browserWsEndpoint, browserConnectHeaders: config.runner.browserConnectHeaders,
      });
      const version = browser.version();
      await browser.close();
      add("browser", true, config.runner.browserWsEndpoint ? `connected to the remote browser (Chromium ${version})` : `Chromium ${version} launches`);
    } catch (error) {
      add("browser", false, message(error));
    }
  }

  const ok = checks.every((c) => c.ok);
  out.log(ok ? "\nAll good." : `\n${checks.filter((c) => !c.ok).length} problem(s) found.`);
  out.result({ ok, exitCode: ok ? 0 : 3, checks });
  return ok ? 0 : 3;
}
