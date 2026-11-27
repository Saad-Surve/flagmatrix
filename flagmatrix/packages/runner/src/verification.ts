import { readFileSync } from "node:fs";
import type { Verification } from "@flagmatrix/contracts";

export interface VerificationOptions {
  env?: NodeJS.ProcessEnv;
  countExperimentEvents?: () => Promise<number>;
  experimentEventsBefore?: number;
  /** The run's matrix.flagsmith.environmentKey; used when set and not a placeholder. */
  environmentKey?: string;
}

/** Seeder placeholders and blanks never identify a real Flagsmith environment. */
export function usableEnvironmentKey(key: string | undefined | null): string | undefined {
  const trimmed = key?.trim();
  if (!trimmed || /^(REPLACED_BY_SEEDER|REPLACE_ME|CHANGE_ME|YOUR_.*|<.*>)$/i.test(trimmed)) return undefined;
  return trimmed;
}

export async function fetchVerification(options: VerificationOptions = {}): Promise<Verification | undefined> {
  const snapshot = await fetchVerificationSnapshot(options);
  if (!snapshot) return undefined;
  return {
    checkedAt: snapshot.checkedAt,
    previewIdentitiesStored: snapshot.previewIdentitiesStored,
    experimentEventsDelta: Math.max(0, snapshot.experimentEvents - (options.experimentEventsBefore ?? snapshot.experimentEvents)),
  };
}

export async function fetchVerificationSnapshot({ env = process.env, countExperimentEvents, environmentKey: preferredKey }: VerificationOptions = {}) {
  const { adminUrl, token, environmentKey } = resolveAdminConfig(env, preferredKey);
  if (!adminUrl || !token || !environmentKey) return undefined;
  const counter = countExperimentEvents ?? (() => countWarehouseEvents(adminUrl, environmentKey, token));

  try {
    const url = new URL(`${adminUrl.replace(/\/+$/, "")}/environments/${encodeURIComponent(environmentKey)}/identities/?q=fm:`);
    const previewIdentitiesStored = await countPreviewIdentities(url, token);
    const experimentEvents = await counter();
    if (!Number.isSafeInteger(experimentEvents) || experimentEvents < 0) throw new Error("Invalid experiment event count");
    return { checkedAt: new Date().toISOString(), previewIdentitiesStored, experimentEvents };
  } catch (error) {
    console.warn("Flagsmith verification failed", error);
    return undefined;
  }
}

async function countPreviewIdentities(firstPage: URL, token: string): Promise<number> {
  const visited = new Set<string>();
  const signal = AbortSignal.timeout(5000);
  let pageUrl: URL | null = firstPage;
  let count = 0;
  while (pageUrl) {
    if (pageUrl.origin !== firstPage.origin || visited.has(pageUrl.href)) {
      throw new Error("Invalid Flagsmith identities pagination link");
    }
    visited.add(pageUrl.href);
    const response = await fetch(pageUrl, { headers: { Authorization: `Token ${token}` }, redirect: "error", signal });
    if (!response.ok) throw new Error(`Flagsmith identities returned HTTP ${response.status}`);
    const page = await response.json() as { results?: Array<{ identifier?: unknown }>; next?: unknown } | null;
    if (!Array.isArray(page?.results)) throw new Error("Invalid Flagsmith identities response");
    for (const result of page.results) {
      if (typeof result?.identifier !== "string") throw new Error("Invalid Flagsmith identity identifier");
      if (result.identifier.startsWith("fm:")) count++;
    }
    if (page.next != null && typeof page.next !== "string") throw new Error("Invalid Flagsmith identities pagination link");
    pageUrl = page.next ? new URL(page.next, pageUrl) : null;
  }
  return count;
}

/**
 * The environment key is, in order: the run's matrix key (when real), the
 * FLAGSMITH_ENVIRONMENT_KEY env var, then the seed file. Admin config otherwise comes from env vars, or from the files the compose seeder writes
 * (FLAGMATRIX_SEED_FILE for the environment key, FLAGMATRIX_ADMIN_TOKEN_FILE for
 * the token) so nobody has to copy keys by hand.
 */
export function resolveAdminConfig(env: NodeJS.ProcessEnv = process.env, preferredKey?: string): { adminUrl?: string; token?: string; environmentKey?: string } {
  let token = env.FLAGSMITH_ADMIN_TOKEN;
  let environmentKey = usableEnvironmentKey(preferredKey) ?? env.FLAGSMITH_ENVIRONMENT_KEY;
  if (!token && env.FLAGMATRIX_ADMIN_TOKEN_FILE) {
    try {
      token = readFileSync(env.FLAGMATRIX_ADMIN_TOKEN_FILE, "utf8").match(/FLAGMATRIX_ADMIN_TOKEN=(\w+)/)?.[1];
    } catch { /* not seeded yet */ }
  }
  if (!environmentKey && env.FLAGMATRIX_SEED_FILE) {
    try {
      environmentKey = (JSON.parse(readFileSync(env.FLAGMATRIX_SEED_FILE, "utf8")) as { environmentKey?: string }).environmentKey;
    } catch { /* not seeded yet */ }
  }
  return { adminUrl: env.FLAGSMITH_ADMIN_API_URL, token, environmentKey };
}

/**
 * Total experiment events Flagsmith's warehouse has received for the
 * environment. The before/after difference is the run's experimentEventsDelta.
 */
export async function countWarehouseEvents(adminUrl: string, environmentKey: string, token: string): Promise<number> {
  const url = `${adminUrl.replace(/\/+$/, "")}/environments/${encodeURIComponent(environmentKey)}/warehouse-connections/`;
  const response = await fetch(url, { headers: { Authorization: `Token ${token}` }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Flagsmith warehouse connections returned HTTP ${response.status}`);
  const body = await response.json() as Array<{ total_events_received?: number | null }> | { results?: Array<{ total_events_received?: number | null }> };
  const connections = Array.isArray(body) ? body : body.results ?? [];
  return connections.reduce((total, connection) => total + (connection.total_events_received ?? 0), 0);
}
