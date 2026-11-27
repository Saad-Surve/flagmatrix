import assert from "node:assert/strict";
import test from "node:test";
import { Matrix } from "@flagmatrix/contracts";
import { FlagsmithAdmin } from "./admin.js";
import { ENV_KEY, startFakeAdmin } from "./fake-admin.js";
import { generateMatrix } from "./generate.js";

test("check reports ok, unauthorized and unreachable", async (t) => {
  const fake = await startFakeAdmin({ authorization: "Token good" });
  t.after(() => fake.close());
  const ok = await new FlagsmithAdmin({ apiUrl: fake.url, token: "good" }).check();
  assert.deepEqual(ok, { ok: true, organisations: [{ id: 1, name: "Acme" }] });
  const bad = await new FlagsmithAdmin({ apiUrl: fake.url, token: "bad" }).check();
  assert.equal(bad.ok === false && bad.reason, "unauthorized");
  const gone = await new FlagsmithAdmin({ apiUrl: "http://127.0.0.1:9/api/v1", token: "x" }).check();
  assert.equal(gone.ok === false && gone.reason, "unreachable");
  assert.match(gone.ok ? "" : gone.message, /Could not reach Flagsmith/);
});

test("lists projects and environments (following pagination without leaving the configured host)", async (t) => {
  const fake = await startFakeAdmin({ authorization: "Token t", paginate: true });
  t.after(() => fake.close());
  const admin = new FlagsmithAdmin({ apiUrl: fake.url, token: "t" });
  assert.deepEqual(await admin.listProjects(1), [{ id: 1, name: "Acme Shop", organisation: 1 }]);
  const envs = await admin.listEnvironments(1);
  assert.deepEqual(envs.map((e) => e.name), ["Development", "Production"]);
  assert.equal(envs[0]!.apiKey, ENV_KEY);
});

test("resolveEnvironment by names, ids, key, and with helpful errors", async (t) => {
  const fake = await startFakeAdmin();
  t.after(() => fake.close());
  const admin = new FlagsmithAdmin({ apiUrl: fake.url, token: "t" });
  assert.equal((await admin.resolveEnvironment({ project: "acme shop", environment: "Development" })).apiKey, ENV_KEY);
  assert.equal((await admin.resolveEnvironment({ project: 1, environment: 6 })).name, "Production");
  assert.equal((await admin.resolveEnvironment({ environment: "PRODKEY" })).name, "Production");
  const byKey = await admin.resolveEnvironment({ environmentKey: ENV_KEY });
  assert.equal(byKey.projectName, "Acme Shop");
  await assert.rejects(admin.resolveEnvironment({ project: "Acme Shop", environment: "Staging" }), /No environment .* matches "Staging". Available: Development, Production/);
  await assert.rejects(admin.resolveEnvironment({ project: "Nope" }), /No project matches "Nope". Available: Acme Shop \(id 1\)/);
  await assert.rejects(admin.resolveEnvironment({ project: "Acme Shop" }), /Which environment\?/);
});

test("describeEnvironment builds the catalog with plain-English segments and experiments", async (t) => {
  const fake = await startFakeAdmin();
  t.after(() => fake.close());
  const catalog = await new FlagsmithAdmin({ apiUrl: fake.url, token: "t" }).describeEnvironment(ENV_KEY);
  assert.equal(catalog.environment.projectName, "Acme Shop");
  const checkout = catalog.features.find((f) => f.name === "checkout_flow")!;
  assert.equal(checkout.type, "MULTIVARIATE");
  assert.equal(checkout.value, "classic");
  assert.deepEqual(checkout.variants.map((v) => v.value), ["express_sheet", "split_pay"]);
  assert.equal(checkout.description, "Which checkout the shopper sees");
  const upsell = catalog.features.find((f) => f.name === "loyalty_upsell_bar")!;
  assert.equal(upsell.enabled, false);
  assert.deepEqual(upsell.overrides.map((o) => [o.segmentName, o.enabled, o.priority]), [["free_metro_users", true, 0]]);
  assert.equal(catalog.features.find((f) => f.name === "dark_mode")!.enabled, false); // identity override ignored
  const free = catalog.segments.find((s) => s.name === "free_metro_users")!;
  assert.equal(free.plainEnglish, "plan is free and city tier is metro");
  assert.deepEqual(free.priorityByFeature, { loyalty_upsell_bar: 0 });
  const [experiment] = catalog.experiments;
  assert.equal(experiment!.feature, "checkout_flow");
  assert.deepEqual(experiment!.variants.map((v) => [v.value, v.weight]), [["classic", 40], ["express_sheet", 40], ["split_pay", 20]]);
  assert.deepEqual(experiment!.metrics, ["order_placed"]);
});

test("an unavailable experiments API is a warning, not a failure", async (t) => {
  const fake = await startFakeAdmin({ experiments: "forbidden" });
  t.after(() => fake.close());
  const catalog = await new FlagsmithAdmin({ apiUrl: fake.url, token: "t" }).describeEnvironment(ENV_KEY);
  assert.deepEqual(catalog.experiments, []);
  assert.match(catalog.warnings[0]!, /Experiments could not be read/);
});

test("generateMatrix: personas and flags carry plain-English descriptions, experiments and a mobile tile", async (t) => {
  const fake = await startFakeAdmin();
  t.after(() => fake.close());
  const admin = new FlagsmithAdmin({ apiUrl: fake.url, token: "t" });
  const { matrix, warnings } = await generateMatrix({
    admin, environmentKey: ENV_KEY, appUrl: "http://shop:3000", browserApiUrl: "http://localhost:8000/api/v1",
    flows: [], features: ["loyalty_upsell_bar"], mobile: true,
  });
  Matrix.parse(matrix);
  assert.deepEqual(warnings, []);
  const persona = matrix.dimensions.find((d) => d.kind === "persona")!;
  assert.equal(persona.kind === "persona" && persona.values.find((v) => v.id === "free_metro_users")!.description, "Users where plan is free and city tier is metro");
  assert.equal(persona.kind === "persona" && persona.values.find((v) => v.id === "vip_beta")!.description, "Opted-in beta testers");
  assert.deepEqual(persona.kind === "persona" && persona.values.find((v) => v.id === "free_metro_users")!.segments, ["free_metro_users"]);
  const checkout = matrix.dimensions.find((d) => d.id === "checkout_flow")!;
  assert.ok(checkout.kind === "flag");
  assert.equal(checkout.experiment, "Checkout A/B/C");
  assert.equal(checkout.label, "Checkout flow"); // no "(experiment)" suffix: dimension.experiment says so
  assert.equal(checkout.description, "Which checkout the shopper sees");
  assert.deepEqual(checkout.values.map((v) => v.id), ["classic", "express_sheet", "split_pay"]);
  const upsell = matrix.dimensions.find((d) => d.id === "loyalty_upsell_bar")!;
  assert.ok(upsell.kind === "flag" && upsell.values.length === 2 && !upsell.experiment);
  assert.equal(matrix.flagsmith.apiUrl, "http://localhost:8000/api/v1");
  assert.equal(matrix.extraTiles.length, 1);
  assert.deepEqual(matrix.extraTiles[0]!.viewport, { id: "mobile", label: "Mobile", width: 390, height: 844, isMobile: true });
  assert.equal((matrix.extraTiles[0]!.picks as Record<string, string>).checkout_flow, "express_sheet");
  assert.equal(matrix.flows[0]!.id, "smoke");
});

test("generateMatrix rejects unknown features", async (t) => {
  const fake = await startFakeAdmin();
  t.after(() => fake.close());
  await assert.rejects(generateMatrix({ admin: new FlagsmithAdmin({ apiUrl: fake.url, token: "t" }), environmentKey: ENV_KEY, appUrl: "http://shop:3000", flows: [], features: ["nope"] }), /no feature named "nope"/);
});
