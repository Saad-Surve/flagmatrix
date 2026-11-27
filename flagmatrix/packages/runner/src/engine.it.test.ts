/**
 * Browser integration tests. Opt-in (needs Chromium): FLAGMATRIX_IT=1 npm test --workspace @flagmatrix/runner
 *   FLAGMATRIX_CHROMIUM_PATH=/path/to/chromium   local launch (default: Playwright's Chromium)
 * The remote-browser test starts `playwright run-server` and skips itself, saying why, if that cannot start.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { RunnerEngine } from "./engine.js";

const enabled = process.env.FLAGMATRIX_IT === "1";
const skip = enabled ? false : "set FLAGMATRIX_IT=1 to run browser integration tests";

interface Seen { slot?: string; width: number; touch: boolean; mobile: boolean; dpr: number }

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function fixtures(t: TestContext) {
  const seen: Seen[] = [];
  const app = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    if (url.pathname === "/seen") {
      const cookie = /fm_slot=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      seen.push({ slot: cookie, width: Number(url.searchParams.get("w")), touch: url.searchParams.get("t") === "1", mobile: url.searchParams.get("m") === "1", dpr: Number(url.searchParams.get("d")) });
      res.end("ok");
      return;
    }
    res.setHeader("content-type", "text/html");
    if (url.pathname === "/covered") {
      res.end(`<!doctype html><button data-testid="go" style="position:absolute;left:20px;top:20px;width:100px;height:40px">Go</button>
        <div aria-label="Promo bar" style="position:absolute;left:0;top:0;width:300px;height:80px;background:#ccc">promo</div>`);
      return;
    }
    res.end(`<!doctype html><meta name="viewport" content="width=device-width"><button data-testid="go" onclick="document.getElementById('r').textContent='done'">Go</button><p id="r" data-testid="result"></p>
      <script>fetch('/seen?w='+innerWidth+'&t='+(navigator.maxTouchPoints>0?1:0)+'&m='+(matchMedia('(pointer:coarse)').matches?1:0)+'&d='+devicePixelRatio)</script>`);
  });
  let planned: unknown;
  const shim = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => { planned = JSON.parse(Buffer.concat(chunks).toString()); res.end("{}"); });
      return;
    }
    const runId = (planned as { runId?: string } | undefined)?.runId ?? null;
    res.end(JSON.stringify({ runId, total: { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 0 }, perSlot: {}, unknownSlotRejected: 0, planRegisteredAt: null }));
  });
  const appUrl = await listen(app);
  const shimUrl = await listen(shim);
  t.after(() => { app.close(); shim.close(); app.closeAllConnections(); shim.closeAllConnections(); });
  const matrix = {
    version: 1, name: "it", app: { baseUrl: appUrl }, flagsmith: { apiUrl: "http://127.0.0.1:9/api/v1", environmentKey: "k" },
    dimensions: [{ id: "flag", kind: "flag", label: "F", feature: "f", values: [{ id: "a", label: "A", enabled: true, value: "a", control: true }, { id: "b", label: "B", enabled: true, value: "b" }] }],
    extraTiles: [{ viewport: { id: "mobile", label: "Mobile", width: 390, height: 844, isMobile: true }, picks: { flag: "b" } }],
    flows: [{ id: "go", label: "Go", steps: [{ action: "goto", path: "/" }, { action: "click", target: { testId: "go" } }, { action: "expectText", target: { testId: "result" }, text: "done" }] }],
  };
  return { matrix, seen, shimUrl, artifactsDir: mkdtempSync(path.join(tmpdir(), "fm-it-")) };
}

function assertRun(report: Awaited<ReturnType<RunnerEngine["run"]>>, seen: Seen[]) {
  assert.deepEqual(report.summary, { passed: 3, failed: 0, errored: 0 });
  const mobileSlot = report.plan.slots.find((s) => s.extra)!;
  const mobile = seen.filter((s) => s.slot === mobileSlot.id);
  assert.ok(mobile.length >= 1);
  assert.equal(mobile[0]!.width, 390);
  assert.equal(mobile[0]!.touch, true, "mobile tile has touch");
  assert.equal(mobile[0]!.mobile, true, "mobile tile has a coarse pointer");
  assert.equal(mobile[0]!.dpr, 2);
  const desktop = seen.find((s) => s.slot !== mobileSlot.id)!;
  assert.equal(desktop.touch, false);
  assert.equal(desktop.width, 1280);
}

test("engine runs a matrix with a locally launched Chromium", { skip, timeout: 120_000 }, async (t) => {
  const f = await fixtures(t);
  const engine = new RunnerEngine({ shimUrl: f.shimUrl, artifactsDir: f.artifactsDir });
  assertRun(await engine.run(f.matrix), f.seen);
});

/** run-server needs the exact Chromium revision this Playwright expects; reuse a sibling revision if only that is installed. */
function browsersPathFor(): string | undefined {
  const require = createRequire(import.meta.url);
  const playwright = require("playwright") as { chromium: { executablePath(): string } };
  const wanted = playwright.chromium.executablePath();
  const revision = /-(\d+)[\\/]/.exec(wanted)?.[1];
  if (!revision) return undefined;
  const root = path.dirname(path.dirname(path.dirname(wanted)));
  const shell = `chromium_headless_shell-${revision}`;
  if (existsSync(path.join(root, shell, "chrome-headless-shell-linux64", "chrome-headless-shell"))) return undefined;
  const sibling = existsSync(root) ? readdirSync(root).find((name) => /^chromium_headless_shell-\d+$/.test(name)) : undefined;
  if (!sibling) return undefined;
  const dir = mkdtempSync(path.join(tmpdir(), "fm-pwb-"));
  symlinkSync(path.join(root, sibling), path.join(dir, shell));
  return dir;
}

async function startRunServer(t: TestContext): Promise<string | undefined> {
  const require = createRequire(import.meta.url);
  const cli = path.join(path.dirname(require.resolve("playwright/package.json")), "cli.js");
  const port = 20000 + Math.floor(Math.random() * 20000);
  const browsersPath = browsersPathFor();
  const child: ChildProcess = spawn(process.execPath, [cli, "run-server", "--port", String(port), "--host", "127.0.0.1"], {
    env: { ...process.env, ...(browsersPath ? { PLAYWRIGHT_BROWSERS_PATH: browsersPath } : {}) }, stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { child.kill("SIGKILL"); child.stdout?.destroy(); child.stderr?.destroy(); });
  const ready = await Promise.race([
    new Promise<boolean>((resolve) => child.stdout!.on("data", (d: Buffer) => { if (/Listening on/.test(String(d))) resolve(true); })),
    new Promise<boolean>((resolve) => child.once("exit", () => resolve(false))),
    new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), 15_000).unref(); }),
  ]);
  return ready ? `ws://127.0.0.1:${port}/` : undefined;
}

test("engine runs a matrix through a remote Playwright browser server (chromium.connect)", { skip, timeout: 120_000 }, async (t) => {
  const endpoint = await startRunServer(t);
  if (!endpoint) return t.skip("`playwright run-server` could not start in this environment");
  const f = await fixtures(t);
  const engine = new RunnerEngine({ shimUrl: f.shimUrl, artifactsDir: f.artifactsDir, browserWsEndpoint: endpoint, browserConnectHeaders: { "x-test": "1" } });
  try {
    assertRun(await engine.run(f.matrix), f.seen);
  } catch (error) {
    // run-server starts but its Chromium cannot launch (browsers not installed for this Playwright revision).
    if (/Executable doesn't exist|browserType\.connect/.test(String(error))) return t.skip(`run-server cannot launch a browser here: ${String(error).split("\n")[0]}`);
    throw error;
  }
});

test("a bad remote endpoint fails with an actionable message", { skip, timeout: 60_000 }, async (t) => {
  const f = await fixtures(t);
  const engine = new RunnerEngine({ shimUrl: f.shimUrl, artifactsDir: f.artifactsDir, browserWsEndpoint: "ws://127.0.0.1:9/?token=secret" });
  await assert.rejects(engine.run(f.matrix), (error: Error) => {
    assert.match(error.message, /Could not connect to the remote browser at ws:\/\/127\.0\.0\.1:9\//);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
});

test("failures carry the box of the covering element (obstructed) or of the target", { skip, timeout: 120_000 }, async (t) => {
  const f = await fixtures(t);
  const matrix = { ...f.matrix, extraTiles: [], assertions: { stepTimeoutMs: 1500 },
    flows: [{ id: "covered", label: "Covered", steps: [{ action: "goto", path: "/covered" }, { action: "click", target: { testId: "go" }, label: "Go" }] },
      { id: "missing", label: "Missing", steps: [{ action: "goto", path: "/" }, { action: "expectText", target: { testId: "go" }, text: "never", label: "Result" }] }] };
  const engine = new RunnerEngine({ shimUrl: f.shimUrl, artifactsDir: f.artifactsDir });
  const covered = await engine.run(matrix, { flowId: "covered" });
  const failure = covered.results[0]!.failure!;
  assert.equal(failure.kind, "obstructed");
  assert.equal(failure.interceptedBy, "Promo bar");
  assert.deepEqual(failure.box, { x: 0, y: 0, width: 300, height: 80 });
  const mismatch = (await engine.run(matrix, { flowId: "missing" })).results[0]!.failure!;
  assert.equal(mismatch.kind, "text_mismatch");
  assert.ok(mismatch.box && mismatch.box.width >= 0);
});
