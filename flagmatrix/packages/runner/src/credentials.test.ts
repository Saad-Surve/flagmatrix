import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { adminFetch, authHeader, guessAuthScheme, parseAuthScheme, parseTokenFile, usableEnvironmentKey } from "./credentials.js";

test("auth header logic: one place, auto-detects by key shape", () => {
  assert.equal(authHeader("abc", "Token"), "Token abc");
  assert.equal(authHeader("k", "Api-Key"), "Api-Key k");
  assert.equal(guessAuthScheme("0123456789abcdef"), "Token");
  assert.equal(guessAuthScheme("Ab12.secretpart"), "Api-Key");
  assert.equal(parseAuthScheme("api-key"), "Api-Key");
  assert.equal(parseAuthScheme("TOKEN"), "Token");
  assert.equal(parseAuthScheme("bearer"), undefined);
});

async function server(accept: string) {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    seen.push(String(req.headers.authorization));
    res.statusCode = req.headers.authorization === accept ? 200 : 401;
    res.end("{}");
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = (s.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/x`, seen, close: () => new Promise<void>((r) => s.close(() => r())) };
}

test("auto mode retries a 401 once with the other scheme and remembers it", async (t) => {
  const s = await server("Token plainkey-1");
  t.after(() => s.close());
  // A dotted key guesses Api-Key; this server only accepts Token.
  const dotted = { token: "dotted.key-1" };
  const s2 = await server("Token dotted.key-1");
  t.after(() => s2.close());
  assert.equal((await adminFetch(dotted, s2.url)).status, 200);
  assert.deepEqual(s2.seen, ["Api-Key dotted.key-1", "Token dotted.key-1"]);
  await adminFetch(dotted, s2.url);
  assert.deepEqual(s2.seen.slice(2), ["Token dotted.key-1"]); // remembered
  assert.equal((await adminFetch({ token: "plainkey-1" }, s.url)).status, 200);
  assert.deepEqual(s.seen, ["Token plainkey-1"]);
});

test("an explicit scheme is never retried", async (t) => {
  const s = await server("Token nope");
  t.after(() => s.close());
  const response = await adminFetch({ token: "abc.def", authScheme: "Api-Key" }, s.url);
  assert.equal(response.status, 401);
  assert.deepEqual(s.seen, ["Api-Key abc.def"]);
});

test("token files: bare, NAME=value, NAME_TOKEN preferred", () => {
  assert.equal(parseTokenFile(" abc \n"), "abc");
  assert.equal(parseTokenFile("A=1\nFLAGMATRIX_ADMIN_TOKEN=tok\nB=2"), "tok");
  assert.equal(parseTokenFile("export X_TOKEN='quoted'"), "quoted");
  assert.equal(parseTokenFile("A=1\nB=2"), undefined);
  assert.equal(parseTokenFile("  "), undefined);
});

test("placeholders are not environment keys", () => {
  for (const key of ["", "REPLACE_ME", "<key>", "YOUR_ENV_KEY", undefined]) assert.equal(usableEnvironmentKey(key), undefined);
  assert.equal(usableEnvironmentKey(" real "), "real");
});
