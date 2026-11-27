#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { exitCodeFor, parseMatrix, RunReport } from "@flagmatrix/contracts";
import { RunnerEngine, generatePlan } from "@flagmatrix/runner";
import { renderHtmlReport } from "./report.js";
import { resolveEnvironmentKey, resolveToken, runInit } from "./init.js";

async function main(args: string[]): Promise<number> {
  const command = args[0];
  if (command === "plan") return planCommand(args.slice(1));
  if (command === "check") return checkCommand(args.slice(1));
  if (command === "init") return initCommand(args.slice(1));
  console.error("Usage: flagmatrix <plan|check|init> [options]\n  init --app-url <url> [--flagsmith-api <admin api url>] [--token <t>] [--environment <key>] [--browser-api-url <url>] [--flows-from <matrix.json>] [--feature <name>]... [--out matrix.json] [--name <n>]\n  plan --matrix <matrix.json>\n  check --url <app-url> [--matrix <matrix.json>] [--shim-url <url>] [--runner-url <url>] [--report <file.html>]");
  return 2;
}

async function planCommand(args: string[]): Promise<number> {
  const options = parseOptions(args, new Set(["matrix", "output"]));
  const matrix = parseMatrix(JSON.parse(await readFile(options.matrix ?? "matrix.json", "utf8")) as unknown);
  const plan = generatePlan(matrix);
  const output = JSON.stringify(plan, null, 2);
  if (options.output) await writeFile(path.resolve(options.output), `${output}\n`);
  else console.log(output);
  return 0;
}

async function initCommand(args: string[]): Promise<number> {
  const features: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--feature") {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error("--feature requires a value");
      features.push(value);
    } else rest.push(args[i]!);
  }
  const o = parseOptions(rest, new Set(["flagsmith-api", "token", "environment", "app-url", "browser-api-url", "flows-from", "out", "name"]));
  if (!o["app-url"]) throw new Error("init requires --app-url <url>");
  return runInit({
    flagsmithApi: o["flagsmith-api"] ?? process.env.FLAGSMITH_ADMIN_API_URL ?? "http://localhost:8000/api/v1",
    token: await resolveToken(o.token),
    environmentKey: await resolveEnvironmentKey(o.environment),
    appUrl: o["app-url"],
    browserApiUrl: o["browser-api-url"],
    flowsFrom: o["flows-from"],
    features,
    out: o.out ?? "matrix.json",
    name: o.name,
  });
}

async function checkCommand(args: string[]): Promise<number> {
  const options = parseOptions(args, new Set(["url", "matrix", "shim-url", "runner-url", "report", "flow"]));
  if (!options.url) throw new Error("check requires --url <app-url>");
  const matrixPath = options.matrix ?? "matrix.json";
  const matrixInput: unknown = JSON.parse(await readFile(matrixPath, "utf8"));
  const input = matrixInput as Record<string, unknown>;
  // Environment key: an explicit FLAGSMITH_ENVIRONMENT_KEY (e.g. docker -e) overrides the matrix's key;
  // otherwise a real key in the matrix is used; placeholders fall back to env/seed-file resolution in the runner.
  const keyOverride = process.env.FLAGSMITH_ENVIRONMENT_KEY?.trim();
  const flagsmith = keyOverride ? { ...(input.flagsmith as object), environmentKey: keyOverride } : input.flagsmith;
  const matrix = parseMatrix({ ...input, ...(flagsmith ? { flagsmith } : {}), app: { ...(input.app as object), baseUrl: options.url } });
  const engine = new RunnerEngine({ shimUrl: options["shim-url"], appUrl: options.url });
  const reportPath = path.resolve(options.report ?? "flagmatrix-report.html");
  let report;
  let reportArtifactBase: string | undefined;
  try {
    const remoteRunnerUrl = options["shim-url"] || process.env.FLAGMATRIX_SHIM_URL ? undefined :
      (options["runner-url"] ?? process.env.FLAGMATRIX_RUNNER_URL ?? "http://localhost:4002").replace(/\/+$/, "");
    const remote = remoteRunnerUrl ? await tryRunnerApi(remoteRunnerUrl, matrix, options.flow) : null;
    if (remote) {
      report = remote.report;
      reportArtifactBase = remoteRunnerUrl;
    } else {
      report = await engine.run(matrix, options.flow);
    }
    await writeFile(reportPath, await renderHtmlReport(report, engine.artifactsDir, reportArtifactBase), "utf8");
    console.log(`Report written to ${reportPath}`);
    console.log(`${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.errored} errors.`);
    if (!report.verification) console.log("Server-side verification absent: shim observations are not proof that Flagsmith stored no identities or experiment events.");
    return exitCodeFor(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await writeFile(reportPath, `<!doctype html><meta charset="utf-8"><title>FlagMatrix check failed</title><h1>FlagMatrix check failed</h1><pre>${escapeHtml(message)}</pre>`, "utf8");
    console.error(`Check failed: ${message}\nReport written to ${reportPath}`);
    return 1;
  }

  async function tryRunnerApi(
    runnerUrl: string,
    matrix: ReturnType<typeof parseMatrix>,
    flowId?: string,
  ): Promise<{ report: ReturnType<typeof RunReport.parse> } | null> {
    let available: Response;
    try {
      available = await fetch(`${runnerUrl}/api/state`, { signal: AbortSignal.timeout(750) });
    } catch {
      return null;
    }
    if (!available.ok) return null;
    await available.body?.cancel();
    const response = await fetch(`${runnerUrl}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ matrix, ...(flowId ? { flowId } : {}) }),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = body && typeof body === "object" && "message" in body ? String(body.message) : `runner returned HTTP ${response.status}`;
      throw new Error(message);
    }
    if (!body || typeof body !== "object") throw new Error("runner returned an invalid response");
    const value = "report" in body ? body.report : body;
    return { report: RunReport.parse(value) };
  }
}

function parseOptions(args: string[], allowed: Set<string>): Record<string, string> {
  const options: Record<string, string> = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const name = arg.slice(2);
    if (!allowed.has(name)) throw new Error(`Unknown option --${name}`);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`--${name} requires a value`);
    options[name] = value;
  }
  return options;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

void main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
