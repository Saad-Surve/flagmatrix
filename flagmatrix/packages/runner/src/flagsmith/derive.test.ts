import assert from "node:assert/strict";
import test from "node:test";
import {
  coerce, derivePersonas, dimensionLabel, evaluateSegment, labelValue, multivariateValues, regexWitness,
  remapExtraTiles, standardValues, valueId, type Segment,
} from "./derive.js";

const seg = (name: string, conds: Array<[string, string, string?]>): Segment => ({
  name,
  rules: [{ type: "ALL", conditions: [], rules: [{ type: "ALL", rules: [], conditions: conds.map(([property, operator, value]) => ({ property, operator, value })) }] }],
});

const shop: Segment[] = [
  seg("free_metro_users", [["plan", "EQUAL", "free"], ["city_tier", "EQUAL", "metro"]]),
  seg("vip_beta", [["beta_opt_in", "EQUAL", "true"]]),
  seg("pro_members", [["plan", "EQUAL", "pro"]]),
];

test("coerce booleans and numbers", () => {
  assert.equal(coerce("true"), true);
  assert.equal(coerce("False"), false);
  assert.equal(coerce("42"), 42);
  assert.equal(coerce("metro"), "metro");
});

test("personas land in exactly their own segment (shop segments)", () => {
  const { personas, warnings } = derivePersonas(shop);
  assert.deepEqual(warnings, []);
  assert.deepEqual(personas.map((p) => p.id), ["free_metro_users", "vip_beta", "pro_members", "no_segment"]);
  const free = personas[0]!;
  assert.equal(free.traits.plan, "free");
  assert.equal(free.traits.city_tier, "metro");
  assert.equal(free.traits.beta_opt_in, false);
  for (const p of personas) {
    const matched = shop.filter((s) => evaluateSegment(s, p.traits)).map((s) => s.name);
    assert.deepEqual(matched, p.segment ? [p.segment] : []);
  }
  assert.equal(personas[1]!.traits.beta_opt_in, true);
  assert.notEqual(personas[3]!.traits.plan, "free");
});

test("numeric, IN, CONTAINS, IS_SET and NOT_EQUAL operators", () => {
  const segs = [
    seg("adults", [["age", "GREATER_THAN_INCLUSIVE", "18"], ["country", "IN", "IN,US"], ["email", "CONTAINS", "@corp"], ["token", "IS_SET"], ["tier", "NOT_EQUAL", "free"]]),
    seg("kids", [["age", "LESS_THAN", "13"]]),
  ];
  const { personas, warnings } = derivePersonas(segs);
  assert.deepEqual(warnings, []);
  const adults = personas.find((p) => p.id === "adults")!;
  assert.equal(adults.traits.age, 18);
  assert.equal(adults.traits.country, "IN");
  assert.ok(String(adults.traits.email).includes("@corp"));
  assert.ok("token" in adults.traits);
  assert.notEqual(adults.traits.tier, "free");
  assert.ok(evaluateSegment(segs[0]!, adults.traits));
  assert.ok(!evaluateSegment(segs[1]!, adults.traits));
});

test("IS_NOT_SET omits the trait; ANY picks a satisfiable branch; NONE negates", () => {
  const segs: Segment[] = [
    { name: "anon", rules: [{ type: "ALL", conditions: [{ property: "email", operator: "IS_NOT_SET" }] }] },
    { name: "either", rules: [{ type: "ANY", conditions: [{ property: "a", operator: "EQUAL", value: "1" }, { property: "b", operator: "EQUAL", value: "2" }] }] },
    { name: "not_banned", rules: [{ type: "NONE", conditions: [{ property: "status", operator: "EQUAL", value: "banned" }] }] },
  ];
  const { personas } = derivePersonas(segs);
  assert.ok(!("email" in personas.find((p) => p.id === "anon")!.traits));
  const either = personas.find((p) => p.id === "either")!;
  assert.ok(evaluateSegment(segs[1]!, either.traits));
  const nb = personas.find((p) => p.id === "not_banned")!;
  assert.ok(nb.traits.status !== "banned");
});

test("PERCENTAGE_SPLIT segments are skipped with a warning", () => {
  const { personas, warnings } = derivePersonas([
    seg("rollout", [["", "PERCENTAGE_SPLIT", "10"]]),
    seg("pro", [["plan", "EQUAL", "pro"]]),
  ]);
  assert.deepEqual(personas.map((p) => p.id), ["pro", "no_segment"]);
  assert.match(warnings[0]!, /PERCENTAGE_SPLIT/);
});

test("regex best effort", () => {
  assert.equal(regexWitness("^abc$"), "abc");
  assert.ok(/@example\.com$/.test(regexWitness("@example\\.com$")!));
  assert.equal(regexWitness("("), undefined);
});

test("value labelling and ids", () => {
  assert.equal(labelValue("express_sheet"), "Express Sheet");
  assert.equal(labelValue("classic"), "Classic");
  assert.equal(labelValue(true), "On");
  assert.equal(labelValue(null, false), "Off");
  assert.equal(labelValue('{"etaMins":18,"fee":29,"label":"Express"}'), "Express (etaMins=18, fee=29)");
  assert.equal(valueId("express_sheet", true, "Express Sheet"), "express_sheet");
  assert.match(valueId('{"a":1}', true, "Express (etaMins=18, fee=29)"), /^[a-z0-9][a-z0-9_-]*$/);
  assert.equal(dimensionLabel("checkout_flow", true), "Checkout Flow (experiment)");
  assert.equal(dimensionLabel("checkout_flow", false), "Checkout Flow");
});

test("multivariate values: env control first, then options", () => {
  const v = multivariateValues({ enabled: true, value: "classic" }, [{ value: "express_sheet" }, { value: "split_pay" }, { value: "classic" }]);
  assert.deepEqual(v.map((x) => x.id), ["classic", "express_sheet", "split_pay"]);
  assert.equal(v[0]!.control, true);
  assert.equal(v[1]!.label, "Express Sheet");
});

test("standard values: distinct values, or on/off for boolean flags", () => {
  const cfg = standardValues([{ enabled: true, value: "a" }, { enabled: true, value: "b" }, { enabled: true, value: "a" }]);
  assert.deepEqual(cfg.map((x) => x.value), ["a", "b"]);
  assert.equal(cfg[0]!.control, true);
  const bool = standardValues([{ enabled: false, value: null }, { enabled: true, value: null }]);
  assert.deepEqual(bool.map((x) => [x.id, x.enabled]), [["off", false], ["on", true]]);
  const single = standardValues([{ enabled: false, value: null }]);
  assert.equal(single.length, 2);
});

test("extra tiles are remapped by unique prefix or dropped", () => {
  const dims = [
    { id: "persona", kind: "persona" as const, label: "U", values: [{ id: "free_metro_users", label: "F", traits: {} }] },
    { id: "delivery_eta_mode", kind: "flag" as const, label: "D", feature: "d", values: [{ id: "x", label: "X", enabled: true }] },
  ];
  const vp = { id: "mobile", label: "M", width: 390, height: 844, isMobile: true };
  const { tiles, warnings } = remapExtraTiles(
    [{ viewport: vp, picks: { persona: "free_metro" } }, { viewport: vp, picks: { persona: "nobody" } }], dims);
  assert.equal(tiles.length, 2);
  assert.deepEqual(tiles[0]!.picks, { persona: "free_metro_users" });
  assert.deepEqual(tiles[1]!.picks, {}); // unmappable pick dropped, tile kept at baseline
  assert.equal(warnings.length, 1);
});

test("extra tile picks are remapped by persona traits and only unmappable picks are dropped", () => {
  const { personas } = derivePersonas(shop);
  const dims = [
    { id: "persona", kind: "persona" as const, label: "U", values: personas.map((p) => ({ id: p.id, label: p.label, traits: p.traits })) },
    { id: "checkout", kind: "flag" as const, label: "C", feature: "checkout", values: [{ id: "classic", label: "Classic", enabled: true }, { id: "sheet", label: "Sheet", enabled: true }] },
  ];
  const sourceDimensions = [{
    id: "persona", kind: "persona" as const, label: "User type",
    values: [{ id: "cheap_city", label: "Cheap City", traits: { plan: "free", city_tier: "metro", beta_opt_in: false } }],
  }];
  const vp = { id: "mobile", label: "M", width: 390, height: 844, isMobile: true };
  const { tiles, warnings } = remapExtraTiles(
    [{ viewport: vp, picks: { persona: "cheap_city", checkout: "express_sheet", delivery_eta: "metro_express" } }],
    dims, { sourceDimensions, segments: shop });
  assert.equal(tiles.length, 1);
  assert.deepEqual(tiles[0]!.picks, { persona: "free_metro_users" });
  assert.equal(warnings.filter((w) => /dropped/.test(w)).length, 2);
  assert.ok(warnings.some((w) => /remapped persona=cheap_city to free_metro_users by traits/.test(w)));
});
