import { readFileSync, realpathSync } from "node:fs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { ENV_KEY, startFakeAdmin } from "@flagmatrix/runner/testing";
import { parseArgs, UsageError } from "./args.js";
import { splitGlobals } from "./cli.js";

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "flagmatrix.js");

async function cli(args: string[], env: Record<string, string> = {}, cwd?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FLAGSMITH_|FLAGMATRIX_)/.test(k)));
  const child = spawn(process.execPath, [bin, ...args], { env: { ...clean, ...env }, cwd, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => { stdout += d; });
  child.stderr.on("data", (d: Buffer) => { stderr += d; });
  const [code] = (await once(child, "close")) as [number | null];
  return { code, stdout, stderr };
}

async function tmp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "fm-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("argument parsing: values, =, lists, booleans, errors", () => {
  const spec = { a: "string", l: "list", b: "boolean" } as const;
  const p = parseArgs(["--a", "1", "--l=x", "--l", "y", "--b"], spec);
  assert.deepEqual([p.strings.a, p.lists.l, p.flags.has("b")], ["1", ["x", "y"], true]);
  assert.throws(() => parseArgs(["--nope"], spec), UsageError);
  assert.throws(() => parseArgs(["--a"], spec), /requires a value/);
  assert.throws(() => parseArgs(["stray"], spec), /Unexpected argument/);
  assert.deepEqual(splitGlobals(["plan", "--json", "--config", "f.yml", "--x"]), { rest: ["plan", "--x"], json: true, config: "f.yml" });
});

test("--help, --version and per-command help", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal((await cli(["--version"])).stdout.trim(), pkg.version);
  const main = await cli(["--help"]);
  assert.equal(main.code, 0);
  for (const word of ["init", "plan", "check", "doctor", "Exit codes:"]) assert.match(main.stdout, new RegExp(word));
  for (const command of ["init", "plan", "check", "doctor"]) {
    const help = await cli([command, "--help"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, new RegExp(`flagmatrix ${command}`));
    assert.match(help.stdout, /Exit codes/);
  }
  assert.equal((await cli(["frobnicate"])).code, 2);
  assert.equal((await cli(["plan", "--wat"])).code, 2);
});

const matrix = {
  version: 1, name: "t", app: { baseUrl: "http://127.0.0.1:1" }, flagsmith: { apiUrl: "http://127.0.0.1:1/api/v1", environmentKey: "k" },
  dimensions: [{ id: "f", kind: "flag", label: "F", feature: "f", values: [{ id: "a", label: "A", enabled: true, control: true }, { id: "b", label: "B", enabled: true }] }],
  flows: [{ id: "x", label: "X", steps: [{ action: "goto", path: "/" }] }],
};

test("plan: human output, --json prints only JSON, missing file is a usage error", async (t) => {
  const dir = await tmp(t);
  await writeFile(path.join(dir, "m.json"), JSON.stringify(matrix));
  const human = await cli(["plan", "--matrix", "m.json"], {}, dir);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /2 combinations -> 2 tiles/);
  const json = await cli(["plan", "--matrix", "m.json", "--json"], {}, dir);
  assert.equal(json.code, 0);
  assert.equal((JSON.parse(json.stdout) as { slots: unknown[] }).slots.length, 2);
  const missing = await cli(["plan", "--matrix", "nope.json"], {}, dir);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /Cannot read matrix file/);
});

test("doctor: invalid config exits 2; unreachable things exit 3; --json is only JSON", async (t) => {
  const dir = await tmp(t);
  await writeFile(path.join(dir, "bad.yml"), "apps:\n  - id: shop\n    url: shop:3000\n");
  const bad = await cli(["doctor", "--config", "bad.yml", "--json", "--skip-browser"], {}, dir);
  assert.equal(bad.code, 2);
  const badJson = JSON.parse(bad.stdout) as { ok: boolean; checks: Array<{ message: string }> };
  assert.equal(badJson.ok, false);
  assert.match(badJson.checks[0]!.message, /apps\[0\]\.url: must be a URL \(got "shop:3000"\)/);

  const down = await cli(["doctor", "--json", "--skip-browser", "--shim-url", "http://127.0.0.1:1"], { FLAGSMITH_ADMIN_TOKEN: "t", FLAGSMITH_API_URL: "http://127.0.0.1:1/api/v1" }, dir);
  assert.equal(down.code, 3);
  const downJson = JSON.parse(down.stdout) as { ok: boolean; checks: Array<{ name: string; ok: boolean }> };
  assert.deepEqual(downJson.checks.filter((c) => !c.ok).map((c) => c.name), ["flagsmith", "safe shim"]);
  const human = await cli(["doctor", "--skip-browser", "--shim-url", "http://127.0.0.1:1"], {}, dir);
  assert.match(human.stdout, /✗ flagsmith token/);
  assert.match(human.stdout, /✓ config/);
});

test("doctor passes against a healthy Flagsmith and shim", async (t) => {
  const dir = await tmp(t);
  const fake = await startFakeAdmin({ authorization: "Token good" });
  const shim = createServer((_req, res) => res.end("{}"));
  shim.listen(0, "127.0.0.1");
  await once(shim, "listening");
  t.after(() => { shim.close(); return fake.close(); });
  const shimUrl = `http://127.0.0.1:${(shim.address() as { port: number }).port}`;
  const result = await cli(["doctor", "--skip-browser", "--json"], { FLAGSMITH_API_URL: fake.url, FLAGSMITH_ADMIN_TOKEN: "good", FLAGMATRIX_SHIM_URL: shimUrl }, dir);
  assert.equal(result.code, 0, result.stdout);
  assert.equal((JSON.parse(result.stdout) as { ok: boolean }).ok, true);
});

const q = { eventBatchesBlocked: 0, identitiesForcedTransient: 0, writesForwarded: 0 };
function report(failed: boolean) {
  const viewport = { id: "d", label: "D", width: 1280, height: 800, isMobile: false };
  return {
    runId: "r1", flowId: "x", startedAt: new Date().toISOString(),
    plan: { runId: "r1", matrixName: "Shop", strategy: "exhaustive", totalCombinations: 1, slots: [{ id: "slot_1", label: "Free Metro", picks: {}, traits: {}, flagOverrides: {}, viewport, baseline: true, extra: false }] },
    results: [{ slotId: "slot_1", flowId: "x", status: failed ? "failed" : "passed", steps: [], quarantine: q, finalScreenshot: "/artifacts/r1/slot_1/0.jpg", ...(failed ? { failure: { kind: "obstructed", caption: "Upsell covers Place Order." } } : {}) }],
    quarantine: q, summary: { passed: failed ? 0 : 1, failed: failed ? 1 : 0, errored: 0 },
  };
}

async function studio(t: TestContext, handler: (body: { app: string; flowId?: string }, auth: string | undefined) => { status: number; body: unknown }) {
  const seen: Array<{ app: string; flowId?: string; auth?: string }> = [];
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith("/artifacts/")) { res.setHeader("content-type", "image/jpeg"); res.end(Buffer.from([0xff, 0xd8, 0xff])); return; }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { app: string; flowId?: string };
    seen.push({ ...body, auth: req.headers.authorization });
    const out = handler(body, req.headers.authorization);
    res.statusCode = out.status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(out.body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}

test("check --server: exit 0 on pass, 1 on failure, 2 on unknown app, 3 when unreachable; report written with server screenshots", async (t) => {
  const dir = await tmp(t);
  const s = await studio(t, (body) => body.app === "nope" ? { status: 404, body: { error: "not_found", message: 'No app "nope".' } } : { status: 200, body: { report: report(body.flowId === "bad") } });
  const ok = await cli(["check", "--server", s.url, "--app", "shop", "--flow", "good", "--report", "r.html", "--token", "sekret", "--json"], {}, dir);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal((JSON.parse(ok.stdout) as { ok: boolean }).ok, true);
  assert.deepEqual(s.seen[0], { app: "shop", flowId: "good", auth: "Bearer sekret" });
  assert.match(await readFile(path.join(dir, "r.html"), "utf8"), /data:image\/jpeg;base64,/);

  const bad = await cli(["check", "--server", s.url, "--app", "shop", "--flow", "bad"], {}, dir);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /Upsell covers Place Order/);
  assert.equal((await cli(["check", "--server", s.url, "--app", "nope"], {}, dir)).code, 2);
  assert.equal((await cli(["check", "--server", s.url], {}, dir)).code, 2);
  const down = await cli(["check", "--server", "http://127.0.0.1:1", "--app", "shop", "--json"], {}, dir);
  assert.equal(down.code, 3);
  assert.equal((JSON.parse(down.stdout) as { ok: boolean; exitCode: number }).exitCode, 3);
});

test("check (local) with an unreachable shim exits 3; a bad flow exits 2", async (t) => {
  const dir = await tmp(t);
  await writeFile(path.join(dir, "m.json"), JSON.stringify(matrix));
  const down = await cli(["check", "--matrix", "m.json", "--shim-url", "http://127.0.0.1:1"], {}, dir);
  assert.equal(down.code, 3);
  assert.match(down.stderr, /Safe Shim is not reachable/);
  const shim = createServer((_req, res) => res.end("{}"));
  shim.listen(0, "127.0.0.1");
  await once(shim, "listening");
  t.after(() => shim.close());
  const flow = await cli(["check", "--matrix", "m.json", "--flow", "zzz", "--shim-url", `http://127.0.0.1:${(shim.address() as { port: number }).port}`], {}, dir);
  assert.equal(flow.code, 2);
});

test("init writes a matrix from Flagsmith (names resolved, plain-English descriptions, --json only JSON)", async (t) => {
  const dir = await tmp(t);
  const fake = await startFakeAdmin();
  t.after(() => fake.close());
  const result = await cli(["init", "--app-url", "http://shop:3000", "--project", "Acme Shop", "--environment", "Development", "--mobile", "--out", "m.json", "--json"],
    { FLAGSMITH_API_URL: fake.url, FLAGSMITH_ADMIN_TOKEN: "t" }, dir);
  assert.equal(result.code, 0, result.stderr);
  const body = JSON.parse(result.stdout) as { file: string };
  // Compare real paths: on macOS the temp dir lives behind the /var → /private/var symlink.
  assert.equal(realpathSync(body.file), realpathSync(path.join(dir, "m.json")));
  const written = JSON.parse(await readFile(path.join(dir, "m.json"), "utf8")) as { flagsmith: { environmentKey: string }; extraTiles: unknown[]; dimensions: Array<{ id: string; experiment?: string }> };
  assert.equal(written.flagsmith.environmentKey, ENV_KEY);
  assert.equal(written.extraTiles.length, 1);
  assert.equal(written.dimensions.find((d) => d.id === "checkout_flow")?.experiment, "Checkout A/B/C");
  assert.equal((await cli(["init"], { FLAGSMITH_ADMIN_TOKEN: "t" }, dir)).code, 2);
  assert.equal((await cli(["init", "--app-url", "http://shop:3000"], {}, dir)).code, 2); // no token
});
