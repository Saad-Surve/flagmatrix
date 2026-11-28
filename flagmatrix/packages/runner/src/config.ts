/**
 * Configuration loading: CLI flag > environment variable > flagmatrix.yml > default.
 * The CLI applies its own flags on top of the returned `ResolvedConfig`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import { Config, type Flow } from "@flagmatrix/contracts";
import { parseConnectHeaders } from "./browser.js";
import { parseAuthScheme, readTokenFile, type AuthScheme } from "./credentials.js";

export const DEFAULT_FLAGSMITH_API_URL = "http://localhost:8000/api/v1";
export const DEFAULT_SHIM_URL = "http://localhost:4001";
const IMAGE_CONFIG_PATH = "/config/flagmatrix.yml";

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join("\n"));
    this.name = "ConfigError";
  }
}

export interface ResolvedApp {
  id: string;
  name: string;
  /** How FlagMatrix's browsers reach the app. */
  url: string;
  publicUrl?: string;
  flagsmith: {
    project?: string | number;
    environment?: string | number;
    environmentKey?: string;
    /** Per-app override, else the global browserApiUrl. */
    browserApiUrl: string;
  };
  /** Absolute path of the app's matrix.json, when configured. Absent = generate from Flagsmith. */
  matrixPath?: string;
  generate: { features: string[]; mobile: boolean };
  flows: Flow[];
}

export interface ResolvedConfig {
  /** Absolute path of the config file that was read, if any. */
  configPath?: string;
  /** Directory relative paths resolve against (the file's directory, else cwd). */
  baseDir: string;
  flagsmith: {
    /** Flagsmith API the shim forwards to. */
    apiUrl: string;
    /** Admin API base (FLAGSMITH_ADMIN_API_URL, else apiUrl). */
    adminApiUrl: string;
    /** Admin token, already read from its file when a file was configured. */
    adminToken?: string;
    /** Explicit Authorization scheme (FLAGSMITH_ADMIN_AUTH_SCHEME / adminAuthScheme); absent = auto. */
    adminAuthScheme?: AuthScheme;
    /** Flagsmith URL as the app's browser code sees it. */
    browserApiUrl: string;
  };
  runner: {
    maxWorkers: number;
    chromiumPath?: string;
    browserWsEndpoint?: string;
    browserConnectHeaders?: Record<string, string>;
  };
  shimUrl: string;
  dataDir: string;
  studio: {
    port: number;
    publicUrl?: string;
    token?: string;
  };
  /** Apps declared in flagmatrix.yml (read-only in the Studio). */
  apps: ResolvedApp[];
}

export interface LoadConfigOptions {
  env?: NodeJS.ProcessEnv;
  /** Config file. Missing explicit file = error; discovery finds none = env-only. */
  path?: string;
  cwd?: string;
}

export async function loadConfig(options: LoadConfigOptions = {}): Promise<ResolvedConfig> {
  const env = options.env ?? process.env;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const issues: string[] = [];

  // ---- locate + read the file
  const explicit = options.path ?? env.FLAGMATRIX_CONFIG?.trim();
  let configPath: string | undefined;
  if (explicit) {
    configPath = path.resolve(cwd, explicit);
    if (!existsSync(configPath)) throw new ConfigError([`${path.basename(configPath)}: config file not found at ${configPath}`]);
  } else {
    configPath = [IMAGE_CONFIG_PATH, path.join(cwd, "flagmatrix.yml")].find((candidate) => existsSync(candidate));
  }
  const label = configPath ? path.basename(configPath) : "flagmatrix.yml";
  const baseDir = configPath ? path.dirname(configPath) : cwd;

  let raw: unknown = {};
  const unset = new Map<string, string[]>();
  if (configPath) {
    try {
      raw = parseYaml(readFileSync(configPath, "utf8")) ?? {};
    } catch (error) {
      const message = error instanceof YAMLParseError ? `${error.message.split("\n")[0]} (line ${error.linePos?.[0].line ?? "?"})` : String(error);
      throw new ConfigError([`${label}: invalid YAML: ${message}`]);
    }
    if (typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError([`${label}: the file must contain a mapping (version, flagsmith, apps, ...)`]);
    raw = interpolate(raw, env, [], unset);
  }

  // ---- validate the file
  const parsed = Config.safeParse(raw);
  let file: Config = Config.parse({});
  if (parsed.success) file = parsed.data;
  else {
    for (const issue of parsed.error.issues) {
      const where = formatPath(issue.path as Array<string | number>);
      const got = valueAt(raw, issue.path as Array<string | number>);
      const hint = unset.get(where);
      issues.push(`${label}: ${where || "(root)"}: ${describeIssue(issue, got)}${hint ? ` (${hint.map((name) => "${" + name + "}").join(", ")} is not set)` : ""}`);
    }
  }

  // ---- environment (wins over the file)
  const envUrl = (name: string): string | undefined => {
    const value = env[name]?.trim();
    if (!value) return undefined;
    if (!isUrl(value)) {
      issues.push(`env ${name}: must be a URL (got "${value}")`);
      return undefined;
    }
    return value;
  };
  const apiUrl = envUrl("FLAGSMITH_API_URL") ?? file.flagsmith.apiUrl ?? DEFAULT_FLAGSMITH_API_URL;
  const adminApiUrl = envUrl("FLAGSMITH_ADMIN_API_URL") ?? apiUrl;
  const browserApiUrl = envUrl("FLAGSMITH_BROWSER_API_URL") ?? file.flagsmith.browserApiUrl ?? DEFAULT_FLAGSMITH_API_URL;
  const shimUrl = envUrl("FLAGMATRIX_SHIM_URL") ?? DEFAULT_SHIM_URL;
  const publicUrl = envUrl("FLAGMATRIX_PUBLIC_URL") ?? file.studio.publicUrl;

  if (file.flagsmith.adminToken && file.flagsmith.adminTokenFile) {
    issues.push(`${label}: flagsmith: set adminToken or adminTokenFile, not both`);
  }
  let adminToken = env.FLAGSMITH_ADMIN_TOKEN?.trim() || undefined;
  if (!adminToken) {
    const tokenFile = env.FLAGSMITH_ADMIN_TOKEN_FILE?.trim()
      ? { file: path.resolve(cwd, env.FLAGSMITH_ADMIN_TOKEN_FILE.trim()), source: "env FLAGSMITH_ADMIN_TOKEN_FILE" }
      : !file.flagsmith.adminToken && file.flagsmith.adminTokenFile
        ? { file: path.resolve(baseDir, file.flagsmith.adminTokenFile), source: `${label}: flagsmith.adminTokenFile` }
        : undefined;
    if (tokenFile) {
      if (!existsSync(tokenFile.file)) issues.push(`${tokenFile.source}: file not found: ${tokenFile.file}`);
      else {
        adminToken = readTokenFile(tokenFile.file);
        if (!adminToken) issues.push(`${tokenFile.source}: no token found in ${tokenFile.file} (expected the bare token, or a NAME_TOKEN=value line)`);
      }
    } else adminToken = file.flagsmith.adminToken;
  }

  let adminAuthScheme: AuthScheme | undefined = file.flagsmith.adminAuthScheme;
  const schemeRaw = env.FLAGSMITH_ADMIN_AUTH_SCHEME?.trim();
  if (schemeRaw) {
    adminAuthScheme = parseAuthScheme(schemeRaw);
    if (!adminAuthScheme) issues.push(`env FLAGSMITH_ADMIN_AUTH_SCHEME: must be Token or Api-Key (got "${schemeRaw}")`);
  }

  const workersRaw = env.FLAGMATRIX_MAX_WORKERS?.trim();
  let maxWorkers = file.runner.maxWorkers ?? 4;
  if (workersRaw) {
    if (/^[1-9]\d*$/.test(workersRaw)) maxWorkers = Number(workersRaw);
    else issues.push(`env FLAGMATRIX_MAX_WORKERS: must be a positive integer (got "${workersRaw}")`);
  }
  let browserConnectHeaders: Record<string, string> | undefined;
  try {
    browserConnectHeaders = parseConnectHeaders(env.FLAGMATRIX_BROWSER_CONNECT_HEADERS);
  } catch (error) {
    issues.push(`env ${(error as Error).message.replace(/^(\S+) /, "$1: ")}`);
  }
  const portRaw = (env.FLAGMATRIX_PORT ?? env.PORT)?.trim();
  let port = 4000;
  if (portRaw) {
    if (/^\d+$/.test(portRaw) && Number(portRaw) <= 65535) port = Number(portRaw);
    else issues.push(`env ${env.FLAGMATRIX_PORT ? "FLAGMATRIX_PORT" : "PORT"}: must be a port number (got "${portRaw}")`);
  }

  const dataDir = path.resolve(cwd, env.FLAGMATRIX_DATA_DIR?.trim() || (isDirectory("/data") ? "/data" : ".flagmatrix"));

  // ---- apps
  const apps: ResolvedApp[] = file.apps.map((app, index) => {
    let matrixPath: string | undefined;
    if (app.matrix) {
      matrixPath = path.resolve(baseDir, app.matrix);
      if (!existsSync(matrixPath)) issues.push(`${label}: apps[${index}].matrix: file not found: ${matrixPath}`);
    }
    if (!matrixPath && app.flows.length === 0 && !app.flagsmith.project && !app.flagsmith.environmentKey && !app.flagsmith.environment) {
      issues.push(`${label}: apps[${index}]: needs a matrix, or flagsmith.project/environment (or environmentKey) to generate one`);
    }
    return {
      id: app.id,
      name: app.name ?? app.id,
      url: app.url,
      ...(app.publicUrl ? { publicUrl: app.publicUrl } : {}),
      flagsmith: {
        ...(app.flagsmith.project !== undefined ? { project: app.flagsmith.project } : {}),
        ...(app.flagsmith.environment !== undefined ? { environment: app.flagsmith.environment } : {}),
        ...(app.flagsmith.environmentKey ? { environmentKey: app.flagsmith.environmentKey } : {}),
        browserApiUrl: app.flagsmith.browserApiUrl ?? browserApiUrl,
      },
      ...(matrixPath ? { matrixPath } : {}),
      generate: app.generate,
      flows: app.flows,
    };
  });

  if (issues.length) throw new ConfigError(issues);
  return {
    ...(configPath ? { configPath } : {}),
    baseDir,
    flagsmith: { apiUrl, adminApiUrl, ...(adminToken ? { adminToken } : {}), ...(adminAuthScheme ? { adminAuthScheme } : {}), browserApiUrl },
    runner: {
      maxWorkers,
      ...(env.FLAGMATRIX_CHROMIUM_PATH?.trim() || file.runner.chromiumPath ? { chromiumPath: env.FLAGMATRIX_CHROMIUM_PATH?.trim() || file.runner.chromiumPath } : {}),
      ...(env.FLAGMATRIX_BROWSER_WS_ENDPOINT?.trim() || file.runner.browserWsEndpoint ? { browserWsEndpoint: env.FLAGMATRIX_BROWSER_WS_ENDPOINT?.trim() || file.runner.browserWsEndpoint } : {}),
      ...(browserConnectHeaders ? { browserConnectHeaders } : {}),
    },
    shimUrl,
    dataDir,
    studio: {
      port,
      ...(publicUrl ? { publicUrl } : {}),
      ...(env.FLAGMATRIX_STUDIO_TOKEN?.trim() || file.studio.token ? { token: env.FLAGMATRIX_STUDIO_TOKEN?.trim() || file.studio.token } : {}),
    },
    apps,
  };
}

// ---------------------------------------------------------------- helpers

/**
 * Replaces `${VAR}` and `${VAR:-default}` in every string. A variable that is unset and has
 * no default becomes "" (and is remembered so a later validation error can say so); blank
 * strings are then treated as absent.
 */
export function interpolate(value: unknown, env: NodeJS.ProcessEnv, at: Array<string | number> = [], unset = new Map<string, string[]>()): unknown {
  if (typeof value === "string") {
    const out = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback: string | undefined) => {
      const current = env[name];
      if (current !== undefined && current !== "") return current;
      if (fallback !== undefined) return fallback;
      const key = formatPath(at);
      unset.set(key, [...(unset.get(key) ?? []), name]);
      return "";
    });
    return out;
  }
  if (Array.isArray(value)) return value.map((item, index) => interpolate(item, env, [...at, index], unset));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const next = interpolate(child, env, [...at, key], unset);
      if (next !== "") out[key] = next; // a blank value is the same as not set
    }
    return out;
  }
  return value;
}

function formatPath(pathParts: Array<string | number>): string {
  return pathParts.reduce<string>((out, part) => typeof part === "number" ? `${out}[${part}]` : out ? `${out}.${part}` : String(part), "");
}

function valueAt(root: unknown, pathParts: Array<string | number>): unknown {
  let current: unknown = root;
  for (const part of pathParts) {
    if (current && typeof current === "object") current = (current as Record<string | number, unknown>)[part];
    else return undefined;
  }
  return current;
}

function describeIssue(issue: { code: string; message: string; format?: string; expected?: string }, got: unknown): string {
  const shown = typeof got === "string" ? `"${got}"` : JSON.stringify(got);
  if (issue.code === "invalid_format" && issue.format === "url") return `must be a URL (got ${shown})`;
  if (issue.code === "invalid_type") {
    return got === undefined ? "is required" : `must be ${article(issue.expected ?? "a different type")} (got ${shown})`;
  }
  return got === undefined || issue.message.includes("got") ? issue.message : `${issue.message} (got ${shown})`;
}

function article(type: string): string {
  return /^[aeiou]/.test(type) ? `an ${type}` : `a ${type}`;
}

function isUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /^(https?|wss?):$/.test(url.protocol) && !!url.hostname;
  } catch {
    return false;
  }
}

function isDirectory(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
