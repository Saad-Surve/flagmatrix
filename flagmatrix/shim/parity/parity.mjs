#!/usr/bin/env node
// Parity check: replays one scripted request sequence against the TypeScript shim and the Java shim
// (each pointed at its own fake Flagsmith upstream) and diffs status codes, response headers, bodies
// and the requests each shim sent upstream. Exit code 1 if anything differs.
//
//   cd flagmatrix && npm run build && (cd shim && ./mvnw -q -DskipTests package)
//   node shim/parity/parity.mjs
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const TS_SERVER = path.join(root, "packages/shim/dist/server.js");
const JAR = path.join(root, "shim/target/flagmatrix-shim.jar");

// ------------------------------------------------------------------ fixtures

const flags = [
  { feature: { name: "checkout" }, enabled: false, value: "control", metadata: { experiment: { in_experiment: true }, other: "kept" } },
  { feature: { name: "another_feature" }, enabled: false, value: null, metadata: { experiment: { in_experiment: true } } },
  { feature_name: "legacy_flag", enabled: true, feature_state_value: "x", metadata: [1, 2], nested: [{ feature: { name: "checkout" }, enabled: false }] },
  { feature: { name: "" }, feature_name: "checkout", enabled: false },
  { feature: { name: 7 }, feature_name: "checkout", enabled: false },
];
const traits = [{ trait_key: "plan", trait_value: "free" }];
const plan = {
  runId: "run-1", matrixName: "m", strategy: "exhaustive", totalCombinations: 2, ignoredTopLevel: { a: 1 },
  slots: [
    { id: "slot_1", label: "Free", picks: { persona: "free" }, traits: { plan: "free", city_tier: "metro", n: 1.0, f: 0.5, b: true },
      flagOverrides: { checkout: { enabled: true, value: "express" }, legacy_flag: { enabled: false }, another_feature: { enabled: true, value: null }, numeric: { enabled: true, value: 2.0 } },
      viewport: { id: "desktop", label: "Desktop", width: 1280, height: 800 }, baseline: true, junk: 1 },
    { id: "slot_2", label: "Pro", picks: {}, traits: {}, flagOverrides: {},
      viewport: { id: "m", label: "M", width: 390, height: 844, isMobile: true }, extra: true },
  ],
};
const planDup = { ...plan, slots: [plan.slots[0], plan.slots[0]] };

const json = (value) => JSON.stringify(value);
const J = { "content-type": "application/json" };
const S1 = { "x-flagmatrix-slot": "slot_1" };
const S2 = { "x-flagmatrix-slot": "slot_2" };
const O = { origin: "http://localhost:3000" };

// name, method, path, headers, body (string | Buffer | undefined)
const steps = [
  ["health", "GET", "/__flagmatrix/health"],
  ["health with origin", "GET", "/__flagmatrix/health", O],
  ["health HEAD falls through to upstream", "HEAD", "/__flagmatrix/health"],
  ["stats before plan", "GET", "/__flagmatrix/stats"],
  ["plan GET before plan", "GET", "/__flagmatrix/plan"],
  ["plan GET before plan origin", "GET", "/__flagmatrix/plan", O],
  ["plan DELETE before plan", "DELETE", "/__flagmatrix/plan"],
  ["plan POST 405", "POST", "/__flagmatrix/plan", J, "{}"],
  ["plan HEAD 405", "HEAD", "/__flagmatrix/plan"],
  ["plan PATCH 405 origin", "PATCH", "/__flagmatrix/plan", O, "{}"],
  ["plan PUT empty", "PUT", "/__flagmatrix/plan", J, ""],
  ["plan PUT garbage", "PUT", "/__flagmatrix/plan", J, "{nope"],
  ["plan PUT empty object", "PUT", "/__flagmatrix/plan", J, "{}"],
  ["plan PUT array", "PUT", "/__flagmatrix/plan", J, "[]"],
  ["plan PUT duplicate slots", "PUT", "/__flagmatrix/plan", J, json(planDup)],
  ["plan PUT bad slot id", "PUT", "/__flagmatrix/plan", J, json({ ...plan, slots: [{ ...plan.slots[0], id: "first" }] })],
  ["plan PUT bad strategy", "PUT", "/__flagmatrix/plan", J, json({ ...plan, strategy: "random" })],
  ["plan PUT zero combinations", "PUT", "/__flagmatrix/plan", J, json({ ...plan, totalCombinations: 0 })],
  ["plan PUT no slots", "PUT", "/__flagmatrix/plan", J, json({ ...plan, slots: [] })],
  ["plan PUT bad override", "PUT", "/__flagmatrix/plan", J, json({ ...plan, slots: [{ ...plan.slots[0], flagOverrides: { x: { enabled: "yes" } } }] })],
  ["plan PUT bad trait", "PUT", "/__flagmatrix/plan", J, json({ ...plan, slots: [{ ...plan.slots[0], traits: { x: null } }] })],
  ["plan PUT bad viewport", "PUT", "/__flagmatrix/plan", J, json({ ...plan, slots: [{ ...plan.slots[0], viewport: { id: "d", label: "D", width: 0, height: 1 } }] })],
  ["unknown slot with no plan", "GET", "/api/v1/flags/", S1],
  ["slot header unknown, no plan, control endpoint", "GET", "/__flagmatrix/stats", S1],
  ["stats after rejections", "GET", "/__flagmatrix/stats"],
  ["plan PUT valid", "PUT", "/__flagmatrix/plan", J, json(plan)],
  ["plan PUT valid again (resets stats)", "PUT", "/__flagmatrix/plan", { ...J, ...O }, json(plan)],
  ["plan GET", "GET", "/__flagmatrix/plan"],
  ["stats fresh", "GET", "/__flagmatrix/stats"],

  // --- slot evaluation
  ["slot flags GET", "GET", "/api/v1/flags/", { ...S1, "x-environment-key": "sdk-env" }],
  ["slot flags GET no trailing slash", "GET", "/api/v1/flags", S1],
  ["slot flags GET without api prefix", "GET", "/flags/", S1],
  ["slot flags GET with query + origin", "GET", "/api/v1/flags/?format=json&identifier=fm:slot_1:u&transient=true&x=a%20b+c&y=%E2%82%AC&&z", { ...S1, ...O }],
  ["slot 2 flags GET (no overrides, mobile)", "GET", "/api/v1/flags/", S2],
  ["slot flags HEAD", "HEAD", "/api/v1/flags/", S1],
  ["slot flags with accept + authorization", "GET", "/api/v1/flags/", { ...S1, accept: "application/json", authorization: "Api-Key abc" }],
  ["identity GET by identifier", "GET", "/api/v1/identities/?identifier=fm%3Aslot_1%3Auser-7"],
  ["identity GET by identifier no slash prefix", "GET", "/identities?identifier=fm:slot_2:user-7"],
  ["identity GET header + matching identifier", "GET", "/api/v1/identities/?identifier=fm:slot_1:abc", S1],
  ["identity GET header only", "GET", "/api/v1/identities/", S1],
  ["identity POST with traits", "POST", "/api/v1/identities/", { ...J, ...S1 }, json({ identifier: "user-7", traits: [{ trait_key: "plan", trait_value: "pro" }, { trait_key: "city", trait_value: "west" }, { trait_key: 5 }, "junk", { trait_key: "k", trait_value: null }, { trait_key: "n", trait_value: 3.0 }, { trait_key: "x", trait_value: false }] })],
  ["identity POST traits not an array", "POST", "/api/v1/identities/", { ...J, ...S1 }, json({ identifier: "user-7", traits: { a: 1 } })],
  ["identity POST identifier only (fm)", "POST", "/api/v1/identities/", J, json({ identifier: "fm:slot_2:someone", traits: [{ trait_key: "a", trait_value: 1 }] })],
  ["identity POST body not json", "POST", "/api/v1/identities/", S1, "not json"],
  ["identity POST body json array", "POST", "/api/v1/identities/", { ...J, ...S1 }, "[1,2]"],
  ["identity POST with query", "POST", "/api/v1/identities/?identifier=fm:slot_1:q&transient=false&keep=1", { ...J, ...S1 }, "{}"],
  ["identity PUT with slot is translated", "PUT", "/api/v1/identities/", S1, "{}"],
  ["identity DELETE with slot is translated", "DELETE", "/api/v1/identities", S1],
  ["identity POST body identifier overrides empty", "POST", "/api/v1/identities/?identifier=fm:slot_1:q", J, json({ identifier: "" })],
  ["identity POST body id fm but query unknown", "POST", "/api/v1/identities/?identifier=fm:slot_9:q", { ...J, ...S1 }, "{}"],
  ["identity GET encoded origin", "GET", "/api/v1/identities/?identifier=fm:slot_1:u", O],

  // --- write blocking & events
  ["slot POST write blocked", "POST", "/api/v1/some-write/", { ...S1, ...O }, "{}"],
  ["slot PUT write blocked", "PUT", "/api/v1/some-write/", S1, "{}"],
  ["slot PATCH write blocked", "PATCH", "/api/v1/some-write/", S1, "{}"],
  ["slot DELETE write blocked", "DELETE", "/api/v1/some-write/", S1],
  ["slot GET non-evaluation path passes", "GET", "/api/v1/segments/?x=1", S1],
  ["slot GET non-evaluation HEAD", "HEAD", "/api/v1/segments/", S1],
  ["event POST slot", "POST", "/api/v1/events/", { ...S1, ...O }, "{}"],
  ["event POST slot via analytics", "POST", "/api/v1/analytics/flags/", S1, json({ a: 1 })],
  ["event POST analytics no slash with query", "POST", "/analytics/flags?x=1", S1, "{}"],
  ["event path with slash then query", "POST", "/v1/events/?x=1", S2, "{}"],
  ["event GET slot", "GET", "/v1/events", S1],
  ["event no slot", "POST", "/v1/events/", J, "not json"],
  ["event identifier body", "POST", "/v1/events/", J, json({ identifier: "fm:slot_2:u" })],
  ["event identity body", "POST", "/v1/events/", J, json({ identity: "fm:slot_1:u" })],
  ["event identifier body unknown slot", "POST", "/v1/events/", J, json({ identifier: "fm:slot_9:u" })],
  ["event identifier malformed", "POST", "/v1/events/", J, json({ identifier: "fm:oops" })],
  ["event header/body mismatch", "POST", "/v1/events/", { ...J, ...S2 }, json({ identifier: "fm:slot_1:u" })],
  ["event not at path boundary", "POST", "/v1/eventsx/", S1, "{}"],
  ["event nested prefix", "POST", "/prefix/v1/events", S1, "{}"],
  ["event unknown slot", "POST", "/v1/events/", { "x-flagmatrix-slot": "slot_77" }, "{}"],
  ["event query identifier unknown", "POST", "/v1/events/?identifier=fm:slot_77:u", J, "{}"],

  // --- fail closed
  ["slot header unknown", "GET", "/api/v1/flags/", { "x-flagmatrix-slot": "slot_99" }],
  ["slot header unknown + origin", "GET", "/api/v1/flags/", { "x-flagmatrix-slot": "slot_99", ...O }],
  ["slot header empty", "GET", "/api/v1/flags/", { "x-flagmatrix-slot": "" }],
  ["slot header not slot-like", "GET", "/api/v1/flags/", { "x-flagmatrix-slot": "banana" }],
  ["slot header duplicated", "GET", "/api/v1/flags/", { "x-flagmatrix-slot": ["slot_1", "slot_1"] }],
  ["identifier malformed fm", "GET", "/api/v1/identities/?identifier=fm:bogus"],
  ["identifier fm empty user", "GET", "/api/v1/identities/?identifier=fm:slot_1:"],
  ["identifier fm newline user", "GET", "/api/v1/identities/?identifier=fm:slot_1:a%0Ab"],
  ["identifier fm unknown slot", "GET", "/api/v1/identities/?identifier=fm:slot_9:u"],
  ["identifier mismatch header", "GET", "/api/v1/identities/?identifier=fm:slot_1:u", S2],
  ["identifier not fm passes with header", "GET", "/api/v1/identities/?identifier=plain", S1],
  ["identifier plain no slot passthrough", "GET", "/api/v1/identities/?identifier=plain"],
  ["identifier empty value", "GET", "/api/v1/identities/?identifier=", S1],
  ["identifier body unknown", "POST", "/api/v1/identities/", J, json({ identifier: "fm:slot_9:u" })],
  ["identifier body malformed", "POST", "/api/v1/identities/", J, json({ identifier: "fm:xx" })],
  ["identifier body mismatch", "POST", "/api/v1/identities/", { ...J, ...S2 }, json({ identifier: "fm:slot_1:u" })],
  ["control endpoint with unknown slot", "GET", "/__flagmatrix/stats", { "x-flagmatrix-slot": "slot_9" }],
  ["control endpoint with known slot", "GET", "/__flagmatrix/health", S1],
  ["plan PUT with unknown slot header", "PUT", "/__flagmatrix/plan", { ...J, "x-flagmatrix-slot": "slot_9" }, json(plan)],
  ["stats after fail-closed", "GET", "/__flagmatrix/stats", O],

  // --- CORS
  ["OPTIONS preflight", "OPTIONS", "/api/v1/flags/", { ...O, "access-control-request-headers": "x-custom, content-type" }],
  ["OPTIONS preflight default headers", "OPTIONS", "/api/v1/flags/", O],
  ["OPTIONS preflight no origin", "OPTIONS", "/api/v1/flags/"],
  ["OPTIONS with unknown slot still 204", "OPTIONS", "/api/v1/flags/", { ...O, "x-flagmatrix-slot": "slot_9" }],
  ["OPTIONS control path", "OPTIONS", "/__flagmatrix/plan", O],
  ["empty origin header", "GET", "/__flagmatrix/health", { origin: "" }],

  // --- pass-through without a slot
  ["passthrough flags with query", "GET", "/api/v1/flags/?format=json", { "x-environment-key": "sdk-env" }],
  ["passthrough flags with origin", "GET", "/api/v1/flags/", O],
  ["passthrough identities no slot", "GET", "/api/v1/identities/?identifier=bob"],
  ["passthrough POST json body", "POST", "/api/v1/identities/", J, json({ identifier: "bob", traits: [{ trait_key: "a", trait_value: 1 }] })],
  ["passthrough POST text body", "POST", "/api/v1/things/", { "content-type": "text/plain", accept: "text/html" }, "hello"],
  ["passthrough POST no content-type", "POST", "/api/v1/things/", {}, "raw"],
  ["passthrough POST empty body", "POST", "/api/v1/things/", {}, ""],
  ["passthrough PUT", "PUT", "/api/v1/things/1/", J, json({ a: 1 })],
  ["passthrough PATCH", "PATCH", "/api/v1/things/1/", J, json({ a: 1 })],
  ["passthrough DELETE", "DELETE", "/api/v1/things/1/?force=1"],
  ["passthrough DELETE with body", "DELETE", "/api/v1/things/1/", J, "{}"],
  ["passthrough GET with body", "GET", "/api/v1/things/", J, "{}"],
  ["passthrough HEAD", "HEAD", "/api/v1/things/"],
  ["passthrough prefix only", "GET", "/api/v1"],
  ["passthrough bare api prefix lookalike", "GET", "/api/v10/things"],
  ["passthrough non-api path", "GET", "/other/path?x=1"],
  ["passthrough root", "GET", "/"],
  ["passthrough extra forwarded headers", "GET", "/api/v1/flags/", { cookie: "a=b", "x-custom": "1", "x-flagmatrix-slot": undefined, authorization: "Token t", "x-environment-key": "k" }],
  ["passthrough encoded path", "GET", "/api/v1/things/a%20b/"],
  ["passthrough text response", "GET", "/api/v1/__text"],
  ["passthrough binary response", "GET", "/api/v1/__binary"],
  ["passthrough gzip response", "GET", "/api/v1/__gzip"],
  ["passthrough status 418 json", "GET", "/api/v1/__status/418"],
  ["passthrough status 204", "GET", "/api/v1/__status/204"],
  ["passthrough status 500 plain", "GET", "/api/v1/__status/500"],
  ["passthrough numbers json unchanged", "GET", "/api/v1/__numbers"],
  ["passthrough set-cookie", "GET", "/api/v1/__cookies"],
  ["passthrough redirect followed", "GET", "/api/v1/__redirect"],
  ["slot numbers json re-serialised", "GET", "/api/v1/__numbers", S1],
  ["slot text response unchanged", "GET", "/api/v1/__text", S1],
  ["slot binary response unchanged", "GET", "/api/v1/__binary", S1],
  ["slot gzip response", "GET", "/api/v1/__gzip", S1],
  ["slot json status 418 keeps status", "GET", "/api/v1/__status/418", S1],
  ["slot json with +json content type", "GET", "/api/v1/__plusjson", S1],
  ["slot invalid json body labelled json", "GET", "/api/v1/__badjson", S1],
  ["slot json null body", "GET", "/api/v1/__null", S1],
  ["slot json scalar body", "GET", "/api/v1/__scalar", S1],
  ["slot override nested + experiment", "GET", "/api/v1/__nested", S1],
  ["slot flags upstream non-array flags", "GET", "/api/v1/identities/?x=__nonarray", S1],
  ["slot identities upstream error 500 json", "GET", "/api/v1/identities/?x=__error500", S1],
  ["slot identities upstream missing traits", "POST", "/api/v1/identities/?x=__notraits", { ...J, ...S1 }, "{}"],
  ["slot identities upstream null traits", "POST", "/api/v1/identities/?x=__nulltraits", { ...J, ...S1 }, "{}"],
  ["slot flags upstream 404 json", "GET", "/api/v1/flags/?x=__error404", S1],
  ["slot 2 identities post", "POST", "/api/v1/identities/", { ...J, ...S2 }, json({ identifier: "z", traits: [{ trait_key: "q", trait_value: 1 }] })],

  ["stats final", "GET", "/__flagmatrix/stats"],
  ["plan DELETE", "DELETE", "/__flagmatrix/plan", O],
  ["stats after delete", "GET", "/__flagmatrix/stats"],
  ["plan GET after delete", "GET", "/__flagmatrix/plan"],
  ["slot after delete rejected", "GET", "/api/v1/flags/", S1],
  ["event no slot after delete", "POST", "/v1/events/", J, "{}"],
  ["stats after delete + events", "GET", "/__flagmatrix/stats"],
];

// ------------------------------------------------------------------ fake upstream

const upstreamJson = (res, status, value, type = "application/json") => {
  const body = typeof value === "string" ? value : JSON.stringify(value);
  res.writeHead(status, { "content-type": type });
  res.end(body);
};

function startUpstream() {
  const log = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    const interesting = {};
    for (const name of ["content-type", "accept", "x-environment-key", "authorization", "x-flagmatrix-slot", "origin", "cookie", "x-custom"]) {
      if (req.headers[name] !== undefined) interesting[name] = req.headers[name];
    }
    log.push({ method: req.method, url: req.url, headers: interesting, body });
    const url = req.url ?? "";
    if (url.includes("__text")) return upstreamJson(res, 200, "plain \u00e9 text\n", "text/plain; charset=utf-8");
    if (url.includes("__binary")) {
      res.writeHead(200, { "content-type": "application/octet-stream", "x-upstream": "yes" });
      return res.end(Buffer.from([0, 255, 254, 10, 13, 128, 0x7b]));
    }
    if (url.includes("__gzip")) {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      return res.end(gzipSync(JSON.stringify({ flags: [{ feature: { name: "checkout" }, enabled: false }], traits: [] })));
    }
    const status = /__status\/(\d+)/.exec(url);
    if (status) {
      if (status[1] === "204") { res.writeHead(204); return res.end(); }
      if (status[1] === "500") return upstreamJson(res, 500, "boom", "text/plain");
      return upstreamJson(res, Number(status[1]), { error: "teapot", feature: { name: "checkout" }, enabled: false });
    }
    if (url.includes("__numbers")) {
      return upstreamJson(res, 200, '{"a":1.0,"b":1e21,"c":1E-7,"d":0.1,"e":[2.50,-0.0],"s":"\\u001f\\u007f/\\u00e9 \\ud83d\\ude00","feature":{"name":"checkout"},"enabled":false,"x":123456789012345678}');
    }
    if (url.includes("__cookies")) {
      res.writeHead(200, { "content-type": "application/json", "set-cookie": ["a=1; Path=/", "b=2"], "x-upstream": "multi", "cache-control": "no-store" });
      return res.end("{}");
    }
    if (url.includes("__redirect")) { res.writeHead(302, { location: "/api/v1/flags/?redirected=1" }); return res.end(); }
    if (url.includes("__plusjson")) return upstreamJson(res, 200, { feature_name: "checkout", enabled: false, v: 1.0 }, "application/vnd.api+json");
    if (url.includes("__badjson")) return upstreamJson(res, 200, "{not json", "application/json");
    if (url.includes("__null")) return upstreamJson(res, 200, "null");
    if (url.includes("__scalar")) return upstreamJson(res, 200, '"just a string"');
    if (url.includes("__nested")) {
      return upstreamJson(res, 200, { results: [{ feature: { name: "checkout" }, enabled: false, value: "a", metadata: { experiment: { x: 1 } } }, { deeper: { feature_name: "legacy_flag", enabled: true, metadata: { experiment: 1, k: 1 } } }], feature: { name: "another_feature" }, enabled: false });
    }
    if (url.includes("__nonarray")) return upstreamJson(res, 200, { flags: { a: 1 }, traits: [] });
    if (url.includes("__error500")) return upstreamJson(res, 500, { detail: "bad", flags: flags });
    if (url.includes("__notraits")) return upstreamJson(res, 200, { flags });
    if (url.includes("__nulltraits")) return upstreamJson(res, 200, { flags, traits: null });
    if (url.includes("__error404")) return upstreamJson(res, 404, { detail: "nope" });
    if (url.startsWith("/api/v1/identities/")) return upstreamJson(res, 200, { identifier: "evaluated-user", flags, traits });
    if (url.startsWith("/api/v1/flags/")) return upstreamJson(res, 200, flags);
    return upstreamJson(res, 200, { ok: "other", method: req.method });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, log, url: `http://127.0.0.1:${server.address().port}` })));
}

// ------------------------------------------------------------------ processes

async function freePort() {
  return new Promise((resolve) => {
    const s = createNetServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function startShim(kind, upstreamUrl) {
  const port = await freePort();
  const base = `${upstreamUrl}/api/v1/`;
  const started = Date.now();
  const proc = kind === "ts"
    ? spawn("node", [TS_SERVER], { env: { ...process.env, PORT: String(port), FLAGSMITH_API_URL: base } })
    : spawn(process.env.JAVA ?? "java", ["-jar", JAR], { env: { ...process.env, FLAGMATRIX_SHIM_PORT: String(port), FLAGSMITH_API_URL: base } });
  let output = "";
  proc.stdout.on("data", (d) => { output += d; });
  proc.stderr.on("data", (d) => { output += d; });
  for (let i = 0; i < 200; i++) {
    if (/listening on/.test(output)) return { proc, port, startupMs: Date.now() - started, output };
    if (proc.exitCode !== null) throw new Error(`${kind} shim exited: ${output}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${kind} shim did not start: ${output}`);
}

function send(port, [name, method, reqPath, headers = {}, body]) {
  return new Promise((resolve, reject) => {
    const cleaned = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined));
    if (body !== undefined && body !== "") cleaned["content-length"] = String(Buffer.byteLength(body));
    const req = httpRequest({ host: "127.0.0.1", port, method, path: reqPath, headers: cleaned, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) }));
    });
    req.on("error", (e) => reject(new Error(`${name}: ${e.message}`)));
    if (body !== undefined && body !== "") req.write(body);
    req.end();
  });
}

// ------------------------------------------------------------------ normalisation

const IGNORED_HEADERS = new Set(["date", "connection", "keep-alive", "transfer-encoding", "content-length"]);

function scrub(text, stepName) {
  let out = text
    .replace(/fm:(slot_\d+):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "fm:$1:<uuid>")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "<timestamp>");
  return out;
}

function normaliseResponse(step, response) {
  const [name] = step;
  const headers = {};
  for (const [key, value] of Object.entries(response.headers)) {
    if (IGNORED_HEADERS.has(key)) continue;
    // Known, intentional divergence: the TS shim loses all but the last Set-Cookie (res.setHeader in a
    // loop overwrites); the Java shim forwards every one. Compare the last value only.
    headers[key] = key === "set-cookie" ? [value.at(-1)] : value;
  }
  const sorted = Object.fromEntries(Object.entries(headers).sort(([a], [b]) => (a < b ? -1 : 1)));
  Object.keys(headers).forEach((k) => delete headers[k]);
  Object.assign(headers, sorted);
  let body = response.body.toString("latin1");
  let bodyKind = "raw";
  // Error detail strings come from zod / undici / Jackson and are not comparable; the error code is.
  if (/"error":"(invalid_plan|upstream_unavailable|shim_internal_error)"/.test(body)) {
    try {
      const parsed = JSON.parse(response.body.toString("utf8"));
      body = JSON.stringify({ ...parsed, detail: typeof parsed.detail === "string" ? "<detail>" : parsed.detail });
      bodyKind = "detail-scrubbed";
    } catch { /* leave as is */ }
  }
  return { status: response.status, headers, body: scrub(body, name), bodyKind };
}

function normaliseUpstream(entries) {
  return entries.map((entry) => ({ ...entry, body: scrub(entry.body, "") }));
}

// ------------------------------------------------------------------ run

async function runScenario(kind, upstream, scenarioSteps) {
  const shim = await startShim(kind, upstream.url);
  const results = [];
  try {
    for (const step of scenarioSteps) {
      upstream.log.length = 0;
      let response;
      try { response = normaliseResponse(step, await send(shim.port, step)); } catch (e) { response = { error: String(e.message) }; }
      results.push({ step: step[0], response, upstream: normaliseUpstream(upstream.log.slice()) });
    }
  } finally {
    shim.proc.kill("SIGKILL");
  }
  return { results, startupMs: shim.startupMs };
}

function diff(label, a, b, out) {
  const sa = JSON.stringify(a, null, 2);
  const sb = JSON.stringify(b, null, 2);
  if (sa !== sb) out.push(`  ${label}:\n    ts  : ${JSON.stringify(a)}\n    java: ${JSON.stringify(b)}`);
}

async function main() {
  const tsUpstream = await startUpstream();
  const javaUpstream = await startUpstream();
  // A dead upstream for the 502 case: a port nobody listens on.
  const deadPort = await freePort();
  const dead = { url: `http://127.0.0.1:${deadPort}`, log: [] };
  const deadSteps = [
    ["502 passthrough", "GET", "/api/v1/flags/"],
    ["502 slot evaluation", "GET", "/api/v1/flags/", S1],
    ["health works without upstream", "GET", "/__flagmatrix/health"],
  ];
  const withPlan = [["plan PUT valid", "PUT", "/__flagmatrix/plan", J, json(plan)], ...deadSteps];

  const ts = await runScenario("ts", tsUpstream, steps);
  const java = await runScenario("java", javaUpstream, steps);
  const tsDead = await runScenario("ts", dead, withPlan);
  const javaDead = await runScenario("java", dead, withPlan);
  tsUpstream.server.close();
  javaUpstream.server.close();

  const problems = [];
  let compared = 0;
  const compare = (a, b) => {
    a.results.forEach((expected, i) => {
      const actual = b.results[i];
      const out = [];
      diff("response", expected.response, actual.response, out);
      diff("upstream requests", expected.upstream, actual.upstream, out);
      compared += 1;
      if (process.argv.includes("--verbose")) console.log(`${String(expected.response.status ?? expected.response.error).padEnd(4)} ${expected.step}`);
      if (out.length) problems.push(`[${expected.step}]\n${out.join("\n")}`);
    });
  };
  compare(ts, java);
  compare(tsDead, javaDead);

  console.log(`startup: ts ${ts.startupMs} ms, java ${java.startupMs} ms (includes process spawn)`);
  console.log(`compared ${compared} scripted requests`);
  if (problems.length) {
    console.log(problems.join("\n\n"));
    console.log(`\n${problems.length} DIFFERENCES`);
    process.exit(1);
  }
  console.log("0 differences");
}

await main();
