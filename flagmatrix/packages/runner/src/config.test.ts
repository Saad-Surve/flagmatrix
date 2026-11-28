import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ConfigError, interpolate, loadConfig } from "./config.js";

async function project(t: TestContext, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "fm-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  }
  return dir;
}

test("no file and no env: defaults", async (t) => {
  const cwd = await project(t, {});
  const config = await loadConfig({ env: {}, cwd });
  assert.equal(config.configPath, undefined);
  assert.equal(config.flagsmith.apiUrl, "http://localhost:8000/api/v1");
  assert.equal(config.flagsmith.adminApiUrl, config.flagsmith.apiUrl);
  assert.equal(config.shimUrl, "http://localhost:4001");
  assert.equal(config.runner.maxWorkers, 4);
  assert.equal(config.studio.port, 4000);
  assert.deepEqual(config.apps, []);
});

test("interpolation: ${VAR}, ${VAR:-default}, unset becomes blank", () => {
  const unset = new Map<string, string[]>();
  const out = interpolate({ a: "x-${A}-${B:-fallback}", n: ["${MISSING}"], keep: 3 }, { A: "1" }, [], unset) as Record<string, unknown>;
  assert.equal(out.a, "x-1-fallback");
  assert.deepEqual(out.n, [""]);
  assert.equal(out.keep, 3);
  assert.deepEqual(unset.get("n[0]"), ["MISSING"]);
});

test("precedence: env > file > default; relative paths resolve against the file; token files", async (t) => {
  const cwd = await project(t, {
    "conf/flagmatrix.yml": `
version: 1
flagsmith:
  apiUrl: http://flagsmith:8000/api/v1
  adminTokenFile: ./secrets/token
  browserApiUrl: \${BROWSER_URL:-http://localhost:8000/api/v1}
runner:
  maxWorkers: 2
apps:
  - id: shop
    name: Acme Shop
    url: http://shop:3000
    matrix: ./matrices/shop.json
    flagsmith: { browserApiUrl: "http://localhost:9000/api/v1" }
  - id: blog
    url: http://blog:3000
    flagsmith: { project: Blog, environment: Dev }
`,
    "conf/secrets/token": "FLAGSMITH_ADMIN_TOKEN=abc123\nOTHER=zzz\n",
    "conf/matrices/shop.json": "{}",
  });
  const file = path.join(cwd, "conf/flagmatrix.yml");
  const fromFile = await loadConfig({ env: {}, path: file, cwd });
  assert.equal(fromFile.flagsmith.apiUrl, "http://flagsmith:8000/api/v1");
  assert.equal(fromFile.flagsmith.adminToken, "abc123");
  assert.equal(fromFile.runner.maxWorkers, 2);
  assert.equal(fromFile.apps[0]!.matrixPath, path.join(cwd, "conf/matrices/shop.json"));
  assert.equal(fromFile.apps[0]!.flagsmith.browserApiUrl, "http://localhost:9000/api/v1");
  assert.equal(fromFile.apps[1]!.flagsmith.browserApiUrl, "http://localhost:8000/api/v1");
  assert.equal(fromFile.apps[1]!.name, "blog");

  const fromEnv = await loadConfig({
    env: { FLAGSMITH_API_URL: "http://env:8000/api/v1", FLAGSMITH_ADMIN_TOKEN: "envtoken", FLAGMATRIX_MAX_WORKERS: "7", FLAGMATRIX_CONFIG: file, FLAGSMITH_ADMIN_AUTH_SCHEME: "Api-Key" },
    cwd,
  });
  assert.equal(fromEnv.flagsmith.apiUrl, "http://env:8000/api/v1");
  assert.equal(fromEnv.flagsmith.adminToken, "envtoken");
  assert.equal(fromEnv.flagsmith.adminAuthScheme, "Api-Key");
  assert.equal(fromEnv.runner.maxWorkers, 7);
});

test("bare token files are trimmed", async (t) => {
  const cwd = await project(t, { "token": "  org.secretvalue \n" });
  const config = await loadConfig({ env: { FLAGSMITH_ADMIN_TOKEN_FILE: "token" }, cwd });
  assert.equal(config.flagsmith.adminToken, "org.secretvalue");
});

test("errors list every issue with its path", async (t) => {
  const cwd = await project(t, {
    "flagmatrix.yml": `
apps:
  - id: Shop
    url: shop:3000
  - id: ok
    url: http://\${HOST}:3000
    matrix: ./missing.json
runner:
  maxWorkers: many
`,
  });
  await assert.rejects(loadConfig({ env: { FLAGSMITH_API_URL: "nope", FLAGMATRIX_MAX_WORKERS: "0" }, cwd }), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    const text = error.issues.join("\n");
    assert.match(text, /flagmatrix\.yml: apps\[0\]\.url: must be a URL \(got "shop:3000"\)/);
    assert.match(text, /flagmatrix\.yml: apps\[0\]\.id: /);
    assert.match(text, /flagmatrix\.yml: apps\[1\]\.url: must be a URL \(got "http:\/\/:3000"\) \(\$\{HOST\} is not set\)/);
    assert.match(text, /flagmatrix\.yml: runner\.maxWorkers: must be a number \(got "many"\)/);
    assert.match(text, /env FLAGSMITH_API_URL: must be a URL \(got "nope"\)/);
    assert.match(text, /env FLAGMATRIX_MAX_WORKERS: must be a positive integer/);
    assert.ok(error.issues.length >= 5);
    return true;
  });
});

test("an explicit missing file and bad YAML are errors; missing token file is reported", async (t) => {
  const cwd = await project(t, { "bad.yml": "apps: [", "ok.yml": "version: 1\nflagsmith:\n  adminTokenFile: ./nope\n" });
  await assert.rejects(loadConfig({ env: {}, path: "absent.yml", cwd }), /config file not found/);
  await assert.rejects(loadConfig({ env: {}, path: "bad.yml", cwd }), /bad\.yml: invalid YAML/);
  await assert.rejects(loadConfig({ env: {}, path: "ok.yml", cwd }), /flagsmith\.adminTokenFile: file not found/);
});

test("adminToken and adminTokenFile together is a config error", async (t) => {
  const cwd = await project(t, {
    "flagmatrix.yml": "version: 1\nflagsmith:\n  adminToken: abc\n  adminTokenFile: ./token\n",
    "token": "def\n",
  });
  await assert.rejects(loadConfig({ env: {}, cwd }), (error: unknown) =>
    error instanceof ConfigError && error.issues.some((issue) => /adminToken or adminTokenFile, not both/.test(issue)));
});
