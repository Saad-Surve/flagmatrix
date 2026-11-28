import { writeFile } from "node:fs/promises";
import path from "node:path";
import { exitCodeFor, isExperimentSafe, parseMatrix, RunReport, SHIM_HEALTH_PATH, type Matrix } from "@flagmatrix/contracts";
import { usableEnvironmentKey, type AdminConfig } from "@flagmatrix/runner";
import { InfraError, parseArgs, UsageError } from "./args.js";
import { adminConfig, findApp, loadCliConfig, makeEngine, readMatrixFile, resolveAppMatrix } from "./context.js";
import { CHECK_HELP } from "./help.js";
import { message, Output } from "./output.js";
import { renderHtmlReport } from "./report.js";

export async function checkCommand(args: string[], json: boolean, configPath?: string): Promise<number> {
  const parsed = parseArgs(args, { server: "string", token: "string", app: "string", flow: "string", matrix: "string", url: "string", "shim-url": "string", report: "string" });
  if (parsed.flags.has("help")) { console.log(CHECK_HELP); return 0; }
  const s = parsed.strings;
  const out = new Output(json);
  const reportPath = path.resolve(s.report ?? "flagmatrix-report.html");

  let report: RunReport;
  let artifactsDir: string;
  let artifactBase: string | undefined;
  let artifactHeaders: Record<string, string> | undefined;
  try {
    if (s.server) {
      if (!s.app) throw new UsageError("check --server needs --app <id>. See \"flagmatrix check --help\".");
      const server = s.server.replace(/\/+$/, "");
      const token = s.token ?? process.env.FLAGMATRIX_STUDIO_TOKEN?.trim();
      artifactHeaders = token ? { authorization: `Bearer ${token}` } : undefined;
      out.log(`Running "${s.app}" on ${server} …`);
      report = await runOnServer(server, s.app, s.flow, artifactHeaders);
      artifactBase = server;
      artifactsDir = "artifacts";
    } else {
      const config = await loadCliConfig(configPath);
      let matrix: Matrix;
      let environmentKey: string | undefined;
      let admin: AdminConfig | undefined = adminConfig(config);
      if (s.app || (!s.matrix && config.apps.length > 0 && configPath)) {
        const resolved = await resolveAppMatrix(config, findApp(config, s.app), (t) => out.warn(t));
        ({ matrix, environmentKey } = resolved);
        admin = resolved.admin ?? admin;
      } else {
        matrix = await readMatrixFile(path.resolve(s.matrix ?? "matrix.json"));
        environmentKey = usableEnvironmentKey(matrix.flagsmith.environmentKey);
      }
      if (s.url) matrix = parseMatrix({ ...matrix, app: { ...matrix.app, baseUrl: s.url } });
      environmentKey = usableEnvironmentKey(process.env.FLAGSMITH_ENVIRONMENT_KEY) ?? environmentKey;
      const engine = makeEngine(config, { shimUrl: s["shim-url"] });
      artifactsDir = engine.artifactsDir;
      await shimPreflight(engine.shimUrl);
      let running: Promise<RunReport>;
      try {
        running = engine.run(matrix, { flowId: s.flow, environmentKey, admin });
      } catch (error) {
        throw new UsageError(message(error));
      }
      try {
        report = await running;
      } catch (error) {
        throw new InfraError(message(error));
      }
    }
  } catch (error) {
    const code = error instanceof UsageError ? 2 : 3;
    await writeFile(reportPath, `<!doctype html><meta charset="utf-8"><title>FlagMatrix check failed</title><h1>FlagMatrix check failed</h1><pre>${escapeHtml(message(error))}</pre>`, "utf8").catch(() => {});
    if (error instanceof UsageError || error instanceof InfraError) {
      out.result({ ok: false, exitCode: code, error: message(error), reportFile: reportPath });
      throw error;
    }
    out.result({ ok: false, exitCode: 3, error: message(error), reportFile: reportPath });
    throw new InfraError(message(error));
  }

  await writeFile(reportPath, await renderHtmlReport(report, artifactsDir, artifactBase, artifactHeaders), "utf8");
  const slots = new Map(report.plan.slots.map((slot) => [slot.id, slot]));
  const failing = report.results.filter((r) => r.status !== "passed").map((r) => ({ slotId: r.slotId, label: slots.get(r.slotId)?.label ?? r.slotId, status: r.status, caption: r.failure?.caption ?? r.status }));
  const exitCode = exitCodeFor(report);
  const safe = isExperimentSafe(report);
  out.log(`Report written to ${reportPath}`);
  out.log(`${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.errored} errors.`);
  for (const f of failing) out.log(`  FAIL ${f.label}: ${f.caption}`);
  for (const impact of report.experimentImpacts ?? []) out.log(`  EXPERIMENT ${impact.message}`);
  out.log(safe ? "No test data reached your experiment." : "TEST DATA LEAKED: Flagsmith stored preview users or experiment events, or the shim forwarded a write.");
  if (!report.verification) out.log("Server-side verification absent: shim observations are not proof that Flagsmith stored no identities or experiment events.");
  out.result({
    ok: exitCode === 0, exitCode, summary: report.summary, experimentSafe: safe, verification: report.verification ?? null,
    failingTiles: failing, experimentImpacts: report.experimentImpacts ?? [], reportFile: reportPath, report,
  });
  return exitCode;
}

async function shimPreflight(shimUrl: string): Promise<void> {
  try {
    const response = await fetch(`${shimUrl.replace(/\/+$/, "")}${SHIM_HEALTH_PATH}`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    throw new InfraError(`The Safe Shim is not reachable at ${shimUrl} (${message(error)}). Start it, or set --shim-url / FLAGMATRIX_SHIM_URL. Run "flagmatrix doctor" for details.`);
  }
}

async function runOnServer(server: string, app: string, flowId: string | undefined, headers: Record<string, string> | undefined): Promise<RunReport> {
  let response: Response;
  try {
    response = await fetch(`${server}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ app, ...(flowId ? { flowId } : {}) }),
    });
  } catch (error) {
    throw new InfraError(`The FlagMatrix server at ${server} is not reachable (${message(error)}).`);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = body && typeof body === "object" && "message" in body ? String((body as { message: unknown }).message) : `HTTP ${response.status}`;
    if (response.status === 401 || response.status === 403) throw new UsageError(`The FlagMatrix server rejected the request: ${detail}. Pass --token or set FLAGMATRIX_STUDIO_TOKEN.`);
    if (response.status === 400 || response.status === 404) throw new UsageError(detail);
    throw new InfraError(`The FlagMatrix server could not run "${app}": ${detail}`);
  }
  const value = body && typeof body === "object" && "report" in body ? (body as { report: unknown }).report : body;
  try {
    return RunReport.parse(value);
  } catch {
    throw new InfraError(`The FlagMatrix server at ${server} returned something that is not a run report. Is this the Studio URL (not the shim)?`);
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}
