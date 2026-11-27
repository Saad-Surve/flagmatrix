import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import test, { type TestContext } from "node:test";
import { createShimServer } from "./server.js";

const plan = {
  runId: "test-run",
  matrixName: "test",
  strategy: "exhaustive",
  totalCombinations: 1,
  slots: [{
    id: "slot_1",
    label: "Free",
    picks: { persona: "free" },
    traits: { plan: "free", city_tier: "metro" },
    flagOverrides: { checkout: { enabled: true, value: "express" } },
    viewport: { id: "desktop", label: "Desktop", width: 1280, height: 800, isMobile: false },
    baseline: true,
    extra: false,
  }],
};

const upstreamFlags = [{
  feature: { name: "checkout" },
  enabled: false,
  value: "control",
  metadata: { experiment: { in_experiment: true }, other: "preserved" },
}, {
  feature: { name: "another_feature" },
  enabled: false,
  value: null,
  metadata: { experiment: { in_experiment: true } },
}];
const upstreamTraits = [{ trait_key: "plan", trait_value: "free" }];
const overriddenFlags = [{
  ...upstreamFlags[0],
  enabled: true,
  value: "express",
  feature_state_value: "express",
  metadata: { other: "preserved" },
}, upstreamFlags[1]];

async function listen(t: TestContext, server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

async function startShim(t: TestContext) {
  const requests: Array<{ method?: string; url?: string; environmentKey?: string | string[]; contentType?: string; body: string }> = [];
  const upstream = await listen(t, createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      method: req.method,
      url: req.url,
      environmentKey: req.headers["x-environment-key"],
      contentType: req.headers["content-type"],
      body: Buffer.concat(chunks).toString("utf8"),
    });
    res.setHeader("content-type", "application/json");
    const payload = req.url?.startsWith("/api/v1/identities/")
      ? { identifier: "evaluated-user", flags: upstreamFlags, traits: upstreamTraits }
      : upstreamFlags;
    res.end(JSON.stringify(payload));
  }));
  const base = await listen(t, createShimServer({ upstreamBase: `${upstream}/api/v1/` }));
  const registerPlan = (input: unknown = plan) => fetch(`${base}/__flagmatrix/plan`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return { base, requests, registerPlan };
}

test("shim validates plans, rejects unknown slots, and quarantines slot events", async (t) => {
  const { base, requests, registerPlan } = await startShim(t);
  assert.equal((await registerPlan({})).status, 400);
  assert.equal((await registerPlan()).status, 200);
  const unknown = await fetch(`${base}/api/v1/flags/`, { headers: { "x-flagmatrix-slot": "slot_99" } });
  assert.equal(unknown.status, 409);
  const event = await fetch(`${base}/api/v1/events/`, { method: "POST", headers: { "x-flagmatrix-slot": "slot_1" }, body: "{}" });
  assert.equal(event.status, 204);
  const write = await fetch(`${base}/api/v1/some-write/`, { method: "POST", headers: { "x-flagmatrix-slot": "slot_1" }, body: "{}" });
  assert.equal(write.status, 403);
  assert.deepEqual(requests, []);
  const stats = await (await fetch(`${base}/__flagmatrix/stats`)).json() as {
    total: { eventBatchesBlocked: number };
    perSlot: Record<string, { eventBatchesBlocked: number }>;
    unknownSlotRejected: number;
  };
  assert.equal(stats.total.eventBatchesBlocked, 1);
  assert.equal(stats.perSlot.slot_1?.eventBatchesBlocked, 1);
  assert.equal(stats.unknownSlotRejected, 1);
});

test("slot flags GET uses transient identity evaluation and returns the overridden flags array", async (t) => {
  const { base, requests, registerPlan } = await startShim(t);
  assert.equal((await registerPlan()).status, 200);
  const response = await fetch(`${base}/api/v1/flags/`, {
    headers: { "x-flagmatrix-slot": "slot_1", "x-environment-key": "sdk-env" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), overriddenFlags);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request?.method, "POST");
  assert.equal(request?.url, "/api/v1/identities/");
  assert.equal(request?.contentType, "application/json");
  assert.equal(request?.environmentKey, "sdk-env");
  const body = JSON.parse(request!.body);
  assert.match(body.identifier, /^fm:slot_1:.+/);
  assert.equal(body.transient, true);
  assert.deepEqual(body.traits, [
    { trait_key: "plan", trait_value: "free" },
    { trait_key: "city_tier", trait_value: "metro" },
  ]);
});

test("slot identity GET and POST return flags and traits after transient evaluation", async (t) => {
  const { base, requests, registerPlan } = await startShim(t);
  assert.equal((await registerPlan()).status, 200);
  const get = await fetch(`${base}/api/v1/identities/?identifier=fm%3Aslot_1%3Auser-7`);
  assert.equal(get.status, 200);
  assert.deepEqual(await get.json(), { flags: overriddenFlags, traits: upstreamTraits });

  const post = await fetch(`${base}/api/v1/identities/`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-flagmatrix-slot": "slot_1" },
    body: JSON.stringify({ identifier: "user-7", traits: [{ trait_key: "plan", trait_value: "pro" }, { trait_key: "city", trait_value: "west" }] }),
  });
  assert.equal(post.status, 200);
  assert.deepEqual(await post.json(), { flags: overriddenFlags, traits: upstreamTraits });
  assert.equal(requests.length, 2);
  const bodies = requests.map((request) => {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/api/v1/identities/");
    const body = JSON.parse(request.body);
    assert.match(body.identifier, /^fm:slot_1:.+/);
    assert.equal(body.transient, true);
    return body;
  });
  assert.deepEqual(bodies[0].traits, [
    { trait_key: "plan", trait_value: "free" },
    { trait_key: "city_tier", trait_value: "metro" },
  ]);
  assert.deepEqual(bodies[1].traits, [
    { trait_key: "plan", trait_value: "free" },
    { trait_key: "city", trait_value: "west" },
    { trait_key: "city_tier", trait_value: "metro" },
  ]);
  const stats = await (await fetch(`${base}/__flagmatrix/stats`)).json() as {
    total: { identitiesForcedTransient: number; writesForwarded: number };
  };
  assert.equal(stats.total.identitiesForcedTransient, 2);
  assert.equal(stats.total.writesForwarded, 0);
});

test("requests without a slot pass through unchanged while a plan is active", async (t) => {
  const { base, requests, registerPlan } = await startShim(t);
  assert.equal((await registerPlan()).status, 200);
  const response = await fetch(`${base}/api/v1/flags/?format=json`, { headers: { "x-environment-key": "sdk-env" } });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), JSON.stringify(upstreamFlags));
  assert.deepEqual(requests, [{
    method: "GET",
    url: "/api/v1/flags/?format=json",
    environmentKey: "sdk-env",
    contentType: undefined,
    body: "",
  }]);
});
