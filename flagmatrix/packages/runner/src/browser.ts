import type { Browser } from "playwright";

export interface BrowserOptions {
  /** Chromium executable for a local launch (FLAGMATRIX_CHROMIUM_PATH). */
  chromiumPath?: string;
  /** Remote Playwright server, e.g. ws://playwright:3000/ (FLAGMATRIX_BROWSER_WS_ENDPOINT). */
  browserWsEndpoint?: string;
  /** Headers for the remote connect, e.g. credentials (FLAGMATRIX_BROWSER_CONNECT_HEADERS). */
  browserConnectHeaders?: Record<string, string>;
}

/** FLAGMATRIX_BROWSER_CONNECT_HEADERS: a JSON object of string headers. */
export function parseConnectHeaders(raw: string | undefined): Record<string, string> | undefined {
  if (!raw?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("FLAGMATRIX_BROWSER_CONNECT_HEADERS must be a JSON object such as {\"Authorization\":\"Bearer ...\"}.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("FLAGMATRIX_BROWSER_CONNECT_HEADERS must be a JSON object such as {\"Authorization\":\"Bearer ...\"}.");
  }
  return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]));
}

/** Connects to the remote browser when a WebSocket endpoint is configured, otherwise launches Chromium. */
export async function openBrowser(options: BrowserOptions = {}): Promise<Browser> {
  let chromium: typeof import("playwright").chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch (error) {
    throw new Error(`Playwright is unavailable. Install the dependencies of FlagMatrix ("npm install playwright"). ${detail(error)}`);
  }
  if (options.browserWsEndpoint) {
    try {
      return await chromium.connect(options.browserWsEndpoint, {
        ...(options.browserConnectHeaders ? { headers: options.browserConnectHeaders } : {}),
        timeout: 30_000,
      });
    } catch (error) {
      throw new Error(
        `Could not connect to the remote browser at ${redact(options.browserWsEndpoint)}. Check FLAGMATRIX_BROWSER_WS_ENDPOINT, that the Playwright server is running ` +
        `(for example "npx playwright run-server --port 3000") and that FLAGMATRIX_BROWSER_CONNECT_HEADERS holds valid credentials. ${detail(error)}`,
      );
    }
  }
  try {
    return await chromium.launch({ headless: true, ...(options.chromiumPath ? { executablePath: options.chromiumPath } : {}) });
  } catch (error) {
    const where = options.chromiumPath ? `the Chromium at ${options.chromiumPath} (FLAGMATRIX_CHROMIUM_PATH)` : "Playwright's Chromium";
    throw new Error(
      `Could not launch ${where}. Install it with "npx playwright install chromium", point FLAGMATRIX_CHROMIUM_PATH at a Chromium executable, ` +
      `or set FLAGMATRIX_BROWSER_WS_ENDPOINT to use a remote browser. ${detail(error)}`,
    );
  }
}

function redact(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    url.username = "";
    url.password = "";
    url.search = "";
    return url.href;
  } catch {
    return endpoint;
  }
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
