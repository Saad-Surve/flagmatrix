import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseMatrix, type Matrix } from "@flagmatrix/contracts";
import {
  ConfigError, FlagsmithAdmin, FlagsmithAdminError, generateMatrix, loadConfig, RunnerEngine, usableEnvironmentKey,
  type AdminConfig, type ResolvedApp, type ResolvedConfig,
} from "@flagmatrix/runner";
import { InfraError, UsageError } from "./args.js";
import { message } from "./output.js";

export async function loadCliConfig(configPath?: string): Promise<ResolvedConfig> {
  try {
    return await loadConfig({ ...(configPath ? { path: configPath } : {}) });
  } catch (error) {
    if (error instanceof ConfigError) throw new UsageError(error.issues.join("\n"));
    throw error;
  }
}

export function adminConfig(config: ResolvedConfig, overrides: { apiUrl?: string; token?: string } = {}): AdminConfig | undefined {
  const token = overrides.token ?? config.flagsmith.adminToken;
  if (!token) return undefined;
  return { apiUrl: overrides.apiUrl ?? config.flagsmith.adminApiUrl, token, ...(config.flagsmith.adminAuthScheme ? { authScheme: config.flagsmith.adminAuthScheme } : {}) };
}

export function requireAdmin(config: ResolvedConfig, overrides: { apiUrl?: string; token?: string } = {}): AdminConfig {
  const admin = adminConfig(config, overrides);
  if (!admin) throw new UsageError("This needs a Flagsmith admin token: set FLAGSMITH_ADMIN_TOKEN (or FLAGSMITH_ADMIN_TOKEN_FILE), or flagsmith.adminToken/adminTokenFile in flagmatrix.yml.");
  return admin;
}

/** Wraps Flagsmith admin failures: unreachable/unauthorised/HTTP errors are infrastructure (3), "no such project" is usage (2). */
export async function flagsmith<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof FlagsmithAdminError) {
      if (error.status !== undefined || error.reason !== "error") throw new InfraError(error.message);
      throw new UsageError(error.message);
    }
    throw error;
  }
}

export function findApp(config: ResolvedConfig, id: string | undefined): ResolvedApp {
  if (!config.apps.length) throw new UsageError("--app needs apps in flagmatrix.yml (use --config <file>), but none are configured.");
  if (!id) {
    if (config.apps.length === 1) return config.apps[0]!;
    throw new UsageError(`Which app? Pass --app <id>. Configured: ${config.apps.map((a) => a.id).join(", ")}.`);
  }
  const app = config.apps.find((candidate) => candidate.id === id);
  if (!app) throw new UsageError(`No app "${id}" in ${config.configPath ?? "flagmatrix.yml"}. Configured: ${config.apps.map((a) => a.id).join(", ")}.`);
  return app;
}

export async function readMatrixFile(file: string): Promise<Matrix> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new UsageError(`Cannot read matrix file ${file}. Create one with "flagmatrix init", or pass --matrix <file>.`);
  }
  try {
    return parseMatrix(JSON.parse(text) as unknown);
  } catch (error) {
    throw new UsageError(`${file} is not a valid matrix: ${message(error)}`);
  }
}

export interface ResolvedRun {
  matrix: Matrix;
  /** Flagsmith environment key to verify against (may be absent when no admin access). */
  environmentKey?: string;
  admin?: AdminConfig;
}

/** The matrix for a flagmatrix.yml app: its matrix file, or generated from Flagsmith. */
export async function resolveAppMatrix(config: ResolvedConfig, app: ResolvedApp, log: (text: string) => void = () => {}): Promise<ResolvedRun> {
  const admin = adminConfig(config);
  let environmentKey = usableEnvironmentKey(app.flagsmith.environmentKey);
  if (app.matrixPath) {
    const matrix = await readMatrixFile(app.matrixPath);
    return {
      matrix: parseMatrix({ ...matrix, app: { ...matrix.app, baseUrl: app.url } }),
      environmentKey: environmentKey ?? usableEnvironmentKey(matrix.flagsmith.environmentKey),
      admin,
    };
  }
  const adm = requireAdmin(config);
  const client = new FlagsmithAdmin(adm);
  if (!environmentKey) environmentKey = (await flagsmith(client.resolveEnvironment(app.flagsmith))).apiKey;
  log(`Generating the matrix for ${app.name} from Flagsmith…`);
  const generated = await flagsmith(generateMatrix({
    admin: client, environmentKey, appUrl: app.url, browserApiUrl: app.flagsmith.browserApiUrl,
    flows: app.flows, features: app.generate.features, mobile: app.generate.mobile, name: app.name,
  }));
  return { matrix: generated.matrix, environmentKey, admin: adm };
}

export function makeEngine(config: ResolvedConfig, extra: { shimUrl?: string; appUrl?: string } = {}): RunnerEngine {
  return new RunnerEngine({
    shimUrl: extra.shimUrl ?? config.shimUrl,
    artifactsDir: path.join(config.dataDir, "artifacts"),
    maxWorkers: config.runner.maxWorkers,
    ...(config.runner.chromiumPath ? { chromiumPath: config.runner.chromiumPath } : {}),
    ...(config.runner.browserWsEndpoint ? { browserWsEndpoint: config.runner.browserWsEndpoint } : {}),
    ...(config.runner.browserConnectHeaders ? { browserConnectHeaders: config.runner.browserConnectHeaders } : {}),
    ...(extra.appUrl ? { appUrl: extra.appUrl } : {}),
  });
}
