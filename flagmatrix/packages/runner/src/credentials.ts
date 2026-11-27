import { readFileSync } from "node:fs";

/** Flagsmith admin API connection (per run or per app). */
export interface AdminConfig {
  /** Admin API base, e.g. http://flagsmith:8000/api/v1 */
  apiUrl: string;
  token: string;
}

/** Placeholders and blanks never identify a real Flagsmith environment. */
export function usableEnvironmentKey(key: string | undefined | null): string | undefined {
  const trimmed = key?.trim();
  if (!trimmed || /^(REPLACED_BY_SEEDER|REPLACE_ME|CHANGE_ME|YOUR_.*|<.*>)$/i.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Secret files hold either the bare token, or `NAME=value` lines (a shell/env style
 * file); in the latter case the first line whose name ends in TOKEN wins.
 */
export function parseTokenFile(content: string): string | undefined {
  const trimmed = content.trim();
  if (!trimmed) return undefined;
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  const assignments = lines.map((line) => /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line));
  if (assignments.some(Boolean)) {
    const hit = assignments.find((match) => match && /TOKEN$/i.test(match[1]!));
    const value = hit?.[2]?.trim().replace(/^(["'])(.*)\1$/, "$2");
    return value || undefined;
  }
  return trimmed;
}

export function readTokenFile(file: string): string | undefined {
  try {
    return parseTokenFile(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** FLAGSMITH_ADMIN_API_URL (else FLAGSMITH_API_URL) + FLAGSMITH_ADMIN_TOKEN (else the *_TOKEN_FILE). */
export function adminFromEnv(env: NodeJS.ProcessEnv = process.env): AdminConfig | undefined {
  const apiUrl = (env.FLAGSMITH_ADMIN_API_URL || env.FLAGSMITH_API_URL)?.trim();
  const token = env.FLAGSMITH_ADMIN_TOKEN?.trim()
    || (env.FLAGSMITH_ADMIN_TOKEN_FILE ? readTokenFile(env.FLAGSMITH_ADMIN_TOKEN_FILE) : undefined);
  return apiUrl && token ? { apiUrl, token } : undefined;
}

/**
 * Admin credentials + environment key for one run. A per-run `admin` and key win;
 * environment variables are the fallback.
 */
export function resolveAdminConfig(
  env: NodeJS.ProcessEnv = process.env,
  preferredKey?: string,
  admin?: AdminConfig,
): { admin?: AdminConfig; environmentKey?: string } {
  return {
    admin: admin ?? adminFromEnv(env),
    environmentKey: usableEnvironmentKey(preferredKey) ?? usableEnvironmentKey(env.FLAGSMITH_ENVIRONMENT_KEY),
  };
}
