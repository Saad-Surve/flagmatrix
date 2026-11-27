import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import test, { type TestContext } from "node:test";
import { Verification } from "@flagmatrix/contracts";
import { fetchVerification, usableEnvironmentKey } from "./verification.js";

async function startAdmin(t: TestContext, listener: RequestListener): Promise<NodeJS.ProcessEnv> {
  const server = createServer(listener);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    FLAGSMITH_ADMIN_API_URL: `http://127.0.0.1:${address.port}/api/v1`,
    FLAGSMITH_ADMIN_TOKEN: "admin-token",
    FLAGSMITH_ENVIRONMENT_KEY: "qa-env",
  };
}

test("verification follows pagination and counts only preview identity prefixes", async (t) => {
  const requests: Array<{ method?: string; url?: string; authorization?: string }> = [];
  const env = await startAdmin(t, (req, res) => {
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
    const lastPage = req.url?.includes("page=2");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      count: 4,
      next: lastPage ? null : "?q=fm%3A&page=2",
      results: lastPage
        ? [{ identifier: "regular-user" }, { identifier: "fm:slot_2:preview" }]
        : [{ identifier: "fm:slot_1:preview" }, { identifier: "contains-fm:only" }],
    }));
  });
  const verification = Verification.parse(await fetchVerification({
    env,
    experimentEventsBefore: 12,
    countExperimentEvents: async () => 15,
  }));
  assert.equal(verification.previewIdentitiesStored, 2);
  assert.equal(verification.experimentEventsDelta, 3);
  assert.deepEqual(requests, [
    { method: "GET", url: "/api/v1/environments/qa-env/identities/?q=fm:", authorization: "Token admin-token" },
    { method: "GET", url: "/api/v1/environments/qa-env/identities/?q=fm%3A&page=2", authorization: "Token admin-token" },
  ]);
});

test("verification accepts edge identity results and defaults the event delta to zero", async (t) => {
  const env = await startAdmin(t, (_req, res) => {
    res.end(JSON.stringify({ results: [{ identifier: "fm:slot_1:preview" }, { identifier: "real-user" }] }));
  });
  const verification = Verification.parse(await fetchVerification({ env }));
  assert.equal(verification.previewIdentitiesStored, 1);
  assert.equal(verification.experimentEventsDelta, 0);
});

test("verification is absent without all admin credentials", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const countExperimentEvents = t.mock.fn(async () => 1);
  assert.equal(await fetchVerification({ env: { FLAGSMITH_ADMIN_TOKEN: "token" }, countExperimentEvents }), undefined);
  assert.equal(countExperimentEvents.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 0);
});

test("a network error omits verification and logs a warning", async (t) => {
  const env = await startAdmin(t, (req) => req.socket.destroy());
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal(await fetchVerification({ env }), undefined);
  assert.equal(warn.mock.callCount(), 1);
});

test("the run's matrix environment key wins over env; placeholders fall back to env", async (t) => {
  const urls: string[] = [];
  const env = await startAdmin(t, (req, res) => {
    urls.push(req.url ?? "");
    res.end(JSON.stringify({ results: [] }));
  });
  await fetchVerification({ env, environmentKey: "app-env", countExperimentEvents: async () => 0 });
  await fetchVerification({ env, environmentKey: "<your-environment-key>", countExperimentEvents: async () => 0 });
  await fetchVerification({ env, countExperimentEvents: async () => 0 });
  assert.deepEqual(urls.map((u) => u.split("/")[4]), ["app-env", "qa-env", "qa-env"]);
  assert.equal(usableEnvironmentKey("<your-environment-key>"), undefined);
  assert.equal(usableEnvironmentKey(" real "), "real");
});
