import type { Verification } from "@flagmatrix/contracts";
import { resolveAdminConfig, usableEnvironmentKey, type AdminConfig } from "./credentials.js";

export { usableEnvironmentKey };

export interface VerificationOptions {
  env?: NodeJS.ProcessEnv;
  countExperimentEvents?: () => Promise<number>;
  experimentEventsBefore?: number;
  /** The run's environment key; used when set and not a placeholder. */
  environmentKey?: string;
  /** Per-run admin API credentials; falls back to FLAGSMITH_* env vars. */
  admin?: AdminConfig;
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

export async function fetchVerificationSnapshot({ env = process.env, countExperimentEvents, environmentKey: preferredKey, admin: preferredAdmin }: VerificationOptions = {}) {
  const { admin, environmentKey } = resolveAdminConfig(env, preferredKey, preferredAdmin);
  if (!admin || !environmentKey) return undefined;
  const { apiUrl: adminUrl, token } = admin;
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
