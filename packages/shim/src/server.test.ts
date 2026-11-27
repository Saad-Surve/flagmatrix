import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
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

test("shim validates plans, rejects unknown slots, and quarantines slot events", async () => {
  const server = createShimServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const invalid = await fetch(`${base}/__flagmatrix/plan`, { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(invalid.status, 400);
    const registered = await fetch(`${base}/__flagmatrix/plan`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(plan) });
    assert.equal(registered.status, 200);
    const unknown = await fetch(`${base}/api/v1/flags/`, { headers: { "x-flagmatrix-slot": "slot_99" } });
    assert.equal(unknown.status, 409);
    const event = await fetch(`${base}/api/v1/events/`, { method: "POST", headers: { "x-flagmatrix-slot": "slot_1" }, body: "{}" });
    assert.equal(event.status, 204);
    const write = await fetch(`${base}/api/v1/some-write/`, { method: "POST", headers: { "x-flagmatrix-slot": "slot_1" }, body: "{}" });
    assert.equal(write.status, 403);
    const stats = await (await fetch(`${base}/__flagmatrix/stats`)).json() as { total: { eventBatchesBlocked: number }; unknownSlotRejected: number };
    assert.equal(stats.total.eventBatchesBlocked, 1);
    assert.equal(stats.unknownSlotRejected, 1);
  } finally {
    server.close();
  }
});

test("slot identity calls are transient, traits merge with slot priority, and forced experiment metadata is stripped", async () => {
  const server = createShimServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const originalFetch = globalThis.fetch;
  let upstreamBody: Record<string, unknown> | undefined;
  let upstreamUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(base)) return originalFetch(input, init);
    upstreamUrl = String(input);
    upstreamBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      flags: [{
        feature: { name: "checkout" },
        enabled: false,
        value: "control",
        metadata: { experiment: { in_experiment: true }, other: "preserved" },
      }],
      traits: [],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await fetch(`${base}/__flagmatrix/plan`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(plan) });
    const response = await fetch(`${base}/api/v1/identities/`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-flagmatrix-slot": "slot_1" },
      body: JSON.stringify({ identifier: "user-7", traits: [{ trait_key: "plan", trait_value: "pro" }, { trait_key: "city", trait_value: "west" }] }),
    });
    const payload = await response.json() as { flags: Array<Record<string, unknown>> };
    assert.equal(response.status, 200);
    assert.match(String(upstreamBody?.identifier), /^fm:slot_1:/);
    assert.equal(upstreamBody?.transient, true);
    assert.equal(upstreamUrl, "http://localhost:8000/api/v1/identities/");
    assert.deepEqual(upstreamBody?.traits, [
      { trait_key: "plan", trait_value: "free" },
      { trait_key: "city", trait_value: "west" },
      { trait_key: "city_tier", trait_value: "metro" },
    ]);
    assert.equal(payload.flags[0]?.enabled, true);
    assert.equal(payload.flags[0]?.value, "express");
    assert.equal(payload.flags[0]?.feature_state_value, "express");
    assert.deepEqual(payload.flags[0]?.metadata, { other: "preserved" });
    const stats = await (await fetch(`${base}/__flagmatrix/stats`)).json() as { total: { identitiesForcedTransient: number; writesForwarded: number } };
    assert.equal(stats.total.identitiesForcedTransient, 1);
    assert.equal(stats.total.writesForwarded, 0);
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
});
