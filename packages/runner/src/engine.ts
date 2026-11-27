import { EventEmitter } from "node:events";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  artifactPath,
  emptyQuarantineStats,
  isEventRequestPath,
  parseMatrix,
  resolveShimUrl,
  SHIM_PLAN_PATH,
  SHIM_STATS_PATH,
  SLOT_COOKIE,
  SLOT_HEADER,
  SHIM_URL_ENV,
  type Failure,
  type FailureKind,
  type Matrix,
  type Plan as PlanType,
  type QuarantineStats,
  type RunEvent,
  type RunReport,
  type Slot,
  type SlotResult,
  type Step,
  type StepResult,
} from "@flagmatrix/contracts";
import { getFlow, generatePlan } from "./planner.js";

type SlotExecution = { result: SlotResult; failure?: Failure };

export interface EngineState {
  running: boolean;
  queueLength: number;
  activeRunId: string | null;
  lastReport: RunReport | null;
  shimUrl: string;
}

export class RunnerEngine extends EventEmitter {
  private queue: Array<() => Promise<void>> = [];
  private running = false;
  private activeRunId: string | null = null;
  private lastReport: RunReport | null = null;
  readonly shimUrl: string;
  readonly artifactsDir: string;
  readonly appUrl?: string;

  constructor(options: { shimUrl?: string; artifactsDir?: string; appUrl?: string } = {}) {
    super();
    this.shimUrl = resolveShimUrl(options.shimUrl, {
      ...process.env,
      [SHIM_URL_ENV]: process.env[SHIM_URL_ENV] ?? "http://localhost:4001",
    });
    this.artifactsDir = path.resolve(options.artifactsDir ?? process.env.ARTIFACTS_DIR ?? "artifacts");
    this.appUrl = options.appUrl ?? process.env.APP_BASE_URL;
  }

  state(): EngineState {
    return {
      running: this.running,
      queueLength: this.queue.length,
      activeRunId: this.activeRunId,
      lastReport: this.lastReport,
      shimUrl: this.shimUrl,
    };
  }

  run(input: unknown, flowId?: string): Promise<RunReport> {
    const parsedMatrix = parseMatrix(input);
    if (parsedMatrix.dimensions.length > 8) throw new Error("A matrix can contain at most 8 dimensions.");
    if (parsedMatrix.dimensions.some((dimension) => dimension.values.length > 20)) {
      throw new Error("A matrix dimension can contain at most 20 values.");
    }
    if (parsedMatrix.extraTiles.length > 20) throw new Error("A matrix can contain at most 20 extra tiles.");
    const totalCombinations = parsedMatrix.dimensions.reduce((total, dimension) => total * dimension.values.length, 1);
    if (!Number.isSafeInteger(totalCombinations) || totalCombinations > 10_000) {
      throw new Error("A matrix can contain at most 10,000 exhaustive combinations.");
    }
    const matrix = this.appUrl
      ? parseMatrix({ ...parsedMatrix, app: { ...parsedMatrix.app, baseUrl: this.appUrl } })
      : parsedMatrix;
    const flow = getFlow(matrix, flowId);
    const runId = randomUUID();
    const plan = generatePlan(matrix, runId);
    if (plan.slots.length > 100) throw new Error("A matrix plan can contain at most 100 tiles.");
    let resolve!: (report: RunReport) => void;
    let reject!: (error: Error) => void;
    const result = new Promise<RunReport>((res, rej) => { resolve = res; reject = rej; });
    const position = this.queue.length + (this.running ? 1 : 0) + 1;
    this.emitEvent({ type: "run_queued", runId, position });
    this.queue.push(async () => {
      this.running = true;
      this.activeRunId = runId;
      try {
        const report = await this.execute(matrix, plan, flow);
        this.lastReport = report;
        resolve(report);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        this.activeRunId = null;
        this.running = false;
        const next = this.queue.shift();
        if (next) void next();
      }
    });
    if (!this.running && this.queue.length === 1) {
      const next = this.queue.shift()!;
      void next();
    }
    return result;
  }

  private emitEvent(event: RunEvent): void {
    this.emit("event", event);
  }

  private async execute(matrix: Matrix, plan: PlanType, flow: ReturnType<typeof getFlow>): Promise<RunReport> {
    const startedAt = new Date().toISOString();
    try {
      await this.registerPlan(plan);
    } catch (error) {
      throw new Error(`Could not register the run plan with the Safe Shim at ${this.shimUrl}: ${detail(error)}`);
    }
    this.emitEvent({ type: "run_started", runId: plan.runId, plan, flowId: flow.id });
    for (const slot of plan.slots) this.emitEvent({ type: "slot_status", runId: plan.runId, slotId: slot.id, status: "queued" });
    let browser;
    try {
      const { chromium } = await import("playwright");
      try {
        browser = await chromium.launch({ headless: true });
      } catch (error) {
        throw new Error(`Playwright Chromium could not launch. Install the browser with "npx playwright install chromium". ${detail(error)}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("Playwright Chromium could not launch")) throw error;
      throw new Error(`Playwright is unavailable. Install the runner dependencies and Chromium ("npx playwright install chromium"). ${detail(error)}`);
    }

    try {
      const results: SlotResult[] = new Array(plan.slots.length);
      let nextIndex = 0;
      const worker = async () => {
        while (true) {
          const index = nextIndex++;
          if (index >= plan.slots.length) return;
          const slot = plan.slots[index]!;
          this.emitEvent({ type: "slot_status", runId: plan.runId, slotId: slot.id, status: "running" });
          try {
            const execution = await runSlot(browser, matrix, plan, slot, flow, this.artifactsDir, this.shimUrl, (step) => {
              this.emitEvent({ type: "slot_step", runId: plan.runId, slotId: slot.id, step });
            });
            results[index] = execution.result;
            if (execution.failure) this.emitEvent({ type: "slot_failed", runId: plan.runId, slotId: slot.id, failure: execution.failure });
            this.emitEvent({ type: "slot_status", runId: plan.runId, slotId: slot.id, status: execution.result.status });
          } catch (error) {
            const failure: Failure = { kind: "internal", caption: "The runner could not execute this tile.", detail: detail(error) };
            results[index] = failedSlot(slot, flow.id, failure);
            this.emitEvent({ type: "slot_failed", runId: plan.runId, slotId: slot.id, failure });
            this.emitEvent({ type: "slot_status", runId: plan.runId, slotId: slot.id, status: "error" });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, plan.slots.length) }, worker));
      const stats = await this.readShimStats();
      const quarantine = stats && stats.runId === plan.runId ? stats.total : emptyQuarantineStats();
      for (const result of results) {
        const perSlot = stats?.perSlot[result.slotId];
        if (perSlot) result.quarantine = perSlot;
      }
      this.emitEvent({ type: "quarantine", runId: plan.runId, total: quarantine, perSlot: stats?.perSlot ?? {} });
      const report: RunReport = {
        runId: plan.runId,
        flowId: flow.id,
        startedAt,
        finishedAt: new Date().toISOString(),
        plan,
        results,
        quarantine,
        summary: {
          passed: results.filter((result) => result.status === "passed").length,
          failed: results.filter((result) => result.status === "failed").length,
          errored: results.filter((result) => result.status === "error").length,
        },
      };
      this.emitEvent({ type: "run_finished", runId: plan.runId, report });
      return report;
    } finally {
      await browser.close();
    }
  }

  private async registerPlan(plan: PlanType): Promise<void> {
    const response = await fetch(`${this.shimUrl}${SHIM_PLAN_PATH}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(plan),
    });
    if (!response.ok) throw new Error(`shim returned HTTP ${response.status}: ${await response.text()}`);
  }

  private async readShimStats(): Promise<{ runId: string | null; total: QuarantineStats; perSlot: Record<string, QuarantineStats> } | null> {
    try {
      const response = await fetch(`${this.shimUrl}${SHIM_STATS_PATH}`);
      if (!response.ok) return null;
      return await response.json() as { runId: string | null; total: QuarantineStats; perSlot: Record<string, QuarantineStats> };
    } catch {
      return null;
    }
  }
}

async function runSlot(
  browser: import("playwright").Browser,
  matrix: Matrix,
  plan: PlanType,
  slot: Slot,
  flow: ReturnType<typeof getFlow>,
  artifactsDir: string,
  shimUrl: string,
  onStep: (step: StepResult) => void,
): Promise<SlotExecution> {
  const started = Date.now();
  const context = await browser.newContext({
    viewport: { width: slot.viewport.width, height: slot.viewport.height },
    isMobile: slot.viewport.isMobile,
    serviceWorkers: "block",
  });
  const base = new URL(matrix.app.baseUrl);
  await context.addCookies([{ name: SLOT_COOKIE, value: slot.id, url: base.origin, sameSite: "Lax" }]);
  const page = await context.newPage();
  const stepResults: StepResult[] = [];
  const shimOrigin = new URL(shimUrl).origin;
  const sourceApi = new URL(matrix.flagsmith.apiUrl);
  const apiPath = sourceApi.pathname.replace(/\/+$/, "");
  const appErrors: Array<{ kind: "http_5xx" | "console_error"; message: string; url?: string }> = [];
  page.on("console", (message) => { if (message.type() === "error") appErrors.push({ kind: "console_error", message: message.text() }); });
  page.on("response", (response) => {
    if (response.status() >= 500) appErrors.push({ kind: "http_5xx", message: `HTTP ${response.status()}`, url: response.url() });
  });

  await context.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    const requestPath = `${requestUrl.pathname}${requestUrl.search}`;
    let destination: URL | null = null;
    if (requestUrl.origin === sourceApi.origin &&
        (requestUrl.pathname === apiPath || requestUrl.pathname.startsWith(`${apiPath}/`))) {
      destination = new URL(`${requestUrl.pathname}${requestUrl.search}`, shimOrigin);
    } else if (isEventRequestPath(requestPath) && requestUrl.origin !== shimOrigin) {
      destination = new URL(requestPath, shimOrigin);
    }
    const headers = { ...route.request().headers() };
    if (destination || requestUrl.origin === shimOrigin) headers[SLOT_HEADER] = slot.id;
    if (destination) {
      try {
        const response = await route.fetch({ url: destination.href, headers });
        await route.fulfill({ response });
      } catch {
        await route.abort();
      }
    } else {
      await route.continue({ headers });
    }
  });

  let finalScreenshot: string | undefined;
  let failure: Failure | undefined;
  try {
    await mkdir(path.join(artifactsDir, plan.runId, slot.id), { recursive: true });
    for (let index = 0; index < flow.steps.length; index++) {
      const step = flow.steps[index]!;
      const startedStep = Date.now();
      try {
        await executeStep(page, base, step, matrix.assertions.stepTimeoutMs);
        const screenshot = await captureStep(page, artifactsDir, plan.runId, slot.id, index);
        finalScreenshot = artifactPath(plan.runId, slot.id, index);
        const result: StepResult = { index, action: step.action, ...(stepLabel(step) ? { label: stepLabel(step) } : {}), status: "passed", durationMs: Date.now() - startedStep, screenshot };
        stepResults.push(result);
        onStep(result);
        if (matrix.assertions.failOnHttp5xx) {
          const responseFailure = appErrors.find((error) => error.kind === "http_5xx");
          if (responseFailure) {
            failure = { kind: "http_5xx", caption: `The app returned ${responseFailure.message}.`, detail: responseFailure.url };
            break;
          }
        }
      } catch (error) {
        const failureInfo = await classifyError(page, step, error);
        failure = { ...failureInfo, stepIndex: index, ...(targetSelector(step) ? { selector: targetSelector(step) } : {}) };
        try {
          finalScreenshot = await captureStep(page, artifactsDir, plan.runId, slot.id, index);
        } catch { /* screenshot is best effort when a page has crashed */ }
        const result: StepResult = { index, action: step.action, ...(stepLabel(step) ? { label: stepLabel(step) } : {}), status: "failed", durationMs: Date.now() - startedStep, ...(finalScreenshot ? { screenshot: finalScreenshot } : {}) };
        stepResults.push(result);
        onStep(result);
        break;
      }
    }
    while (stepResults.length < flow.steps.length) {
      const index = stepResults.length;
      const step = flow.steps[index]!;
      const skipped: StepResult = { index, action: step.action, ...(stepLabel(step) ? { label: stepLabel(step) } : {}), status: "skipped", durationMs: 0 };
      stepResults.push(skipped);
      onStep(skipped);
    }
    if (!failure && matrix.assertions.failOnConsoleError) {
      const consoleError = appErrors.find((error) => error.kind === "console_error");
      if (consoleError) failure = { kind: "console_error", caption: "The app reported a browser console error.", detail: consoleError.message };
    }
    if (!failure && matrix.assertions.failOnHttp5xx) {
      const responseFailure = appErrors.find((error) => error.kind === "http_5xx");
      if (responseFailure) failure = { kind: "http_5xx", caption: `The app returned ${responseFailure.message}.`, detail: responseFailure.url };
    }
  } catch (error) {
    failure = { kind: "internal", caption: "The runner could not execute this tile.", detail: detail(error) };
  } finally {
    await context.close();
  }
  const status = failure ? (failure.kind === "internal" ? "error" : "failed") : "passed";
  return {
    result: {
      slotId: slot.id,
      flowId: flow.id,
      status,
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      steps: stepResults,
      ...(failure ? { failure } : {}),
      ...(finalScreenshot ? { finalScreenshot } : {}),
      quarantine: emptyQuarantineStats(),
    },
    ...(failure ? { failure } : {}),
  };
}

async function executeStep(page: import("playwright").Page, base: URL, step: Step, timeout: number): Promise<void> {
  if (step.action === "goto") {
    const target = new URL(step.path, base);
    if (target.origin !== base.origin) throw new ActionError("navigation", "Flow navigation must stay on the configured app origin");
    const response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout });
    if (response && response.status() >= 500) throw new ActionError("http_5xx", `Navigation returned HTTP ${response.status()}`);
    return;
  }
  const locator = findTarget(page, step.target);
  await locator.waitFor({ state: "attached", timeout });
  if (step.action === "expectVisible") {
    await locator.waitFor({ state: "visible", timeout });
    return;
  }
  if (step.action === "expectText") {
    await locator.waitFor({ state: "visible", timeout });
    const text = await locator.innerText({ timeout });
    if (!text.includes(step.text)) throw new ActionError("text_mismatch", `Expected text "${step.text}", received "${text}"`);
    return;
  }
  if (step.action === "fill") {
    if (!await locator.isVisible()) throw new ActionError("not_visible", "Target is not visible");
    if (!await locator.isEnabled()) throw new ActionError("disabled", "Target is disabled");
    await locator.fill(step.text, { timeout });
    return;
  }
  if (step.action === "click") {
    if (!await locator.isVisible()) throw new ActionError("not_visible", "Target is not visible");
    if (!await locator.isEnabled()) throw new ActionError("disabled", "Target is disabled");
    await locator.click({ timeout });
  }
}

function findTarget(page: import("playwright").Page, target: Extract<Step, { action: "click" }>["target"]): import("playwright").Locator {
  if ("testId" in target) return page.getByTestId(target.testId);
  if ("id" in target) return page.locator(`#${escapeCssId(target.id)}`);
  return page.locator(target.css);
}

function escapeCssId(value: string): string {
  return value.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}

class ActionError extends Error {
  constructor(readonly kind: FailureKind, message: string) { super(message); }
}

async function classifyError(page: import("playwright").Page, step: Step, error: unknown): Promise<Failure> {
  if (error instanceof ActionError) {
    if (error.kind === "http_5xx") return { kind: "http_5xx", caption: error.message, detail: error.message };
    if (error.kind === "text_mismatch") return { kind: "text_mismatch", caption: `Expected ${quoted(step.action === "expectText" ? step.text : "text")} in ${quoted(stepLabel(step) ?? "the target")}.`, detail: error.message };
    return { kind: error.kind, caption: failureCaption(error.kind, step), detail: error.message };
  }
  const message = detail(error);
  if (/intercepts pointer events|intercepts the pointer/i.test(message)) {
    let interceptedBy: string | undefined;
    if (step.action === "click") {
      try {
        const locator = findTarget(page, step.target);
        const box = await locator.boundingBox();
        if (box) interceptedBy = await page.evaluate(({ x, y }) => {
          const element = document.elementFromPoint(x, y);
          if (!element) return undefined;
          if (element.closest('[data-testid="loyalty-upsell"]')) return "Loyalty upsell bar";
          const label = element.getAttribute("aria-label") || element.getAttribute("data-testid") || element.textContent?.trim();
          return label?.slice(0, 100) || element.tagName.toLowerCase();
        }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
      } catch { /* retain generic obstruction caption */ }
    }
    const caption = interceptedBy === "Loyalty upsell bar" && stepLabel(step) === "Place Order"
      ? "Loyalty upsell bar covers Place Order button."
      : interceptedBy ? `${stepLabel(step) ?? "The target"} is covered by ${interceptedBy}.` : `${stepLabel(step) ?? "The target"} is obstructed by another element.`;
    return { kind: "obstructed", caption, detail: message, ...(interceptedBy ? { interceptedBy } : {}) };
  }
  const locator = step.action === "goto" ? null : findTarget(page, step.target);
  try {
    if (locator && await locator.count() === 0) return { kind: "not_found", caption: `${stepLabel(step) ?? "The target"} was not found.`, detail: message };
    if (locator && await locator.count() > 0) {
      if (!await locator.isVisible()) return { kind: "not_visible", caption: `${stepLabel(step) ?? "The target"} is not visible.`, detail: message };
      if (["click", "fill"].includes(step.action) && !await locator.isEnabled()) return { kind: "disabled", caption: `${stepLabel(step) ?? "The target"} is disabled.`, detail: message };
    }
  } catch { /* use timeout classification below */ }
  const kind: FailureKind = step.action === "goto" ? "navigation" : /timeout/i.test(message) ? "timeout" : "internal";
  return { kind, caption: failureCaption(kind, step), detail: message };
}

function failureCaption(kind: FailureKind, step: Step): string {
  const label = stepLabel(step) ?? "The target";
  const messages: Partial<Record<FailureKind, string>> = {
    not_found: `${label} was not found.`,
    not_visible: `${label} is not visible.`,
    disabled: `${label} is disabled.`,
    timeout: `${label} did not become ready before the timeout.`,
    navigation: "The page could not be loaded.",
    http_5xx: "The app returned a server error.",
    console_error: "The app reported a browser console error.",
    internal: "The runner could not execute this step.",
  };
  return messages[kind] ?? `${label} failed.`;
}

function targetSelector(step: Step): string | undefined {
  if (step.action === "goto") return undefined;
  if ("testId" in step.target) return `[data-testid="${step.target.testId}"]`;
  if ("id" in step.target) return `#${step.target.id}`;
  return step.target.css;
}

function stepLabel(step: Step): string | undefined {
  return step.action === "goto" ? undefined : step.label;
}

function quoted(value: string): string { return `"${value}"`; }
function detail(error: unknown): string { return error instanceof Error ? error.message : String(error); }

async function captureStep(page: import("playwright").Page, artifactsDir: string, runId: string, slotId: string, stepIndex: number): Promise<string> {
  const file = path.join(artifactsDir, runId, slotId, `${stepIndex}.jpg`);
  await page.screenshot({ path: file, type: "jpeg", quality: 75, timeout: 5000 });
  return artifactPath(runId, slotId, stepIndex);
}

function failedSlot(slot: Slot, flowId: string, failure: Failure): SlotResult {
  return {
    slotId: slot.id,
    flowId,
    status: "error",
    steps: [],
    failure,
    quarantine: emptyQuarantineStats(),
  };
}
