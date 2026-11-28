import assert from "node:assert/strict";
import test from "node:test";
import { describeSegment } from "./describe.js";

const all = (...conditions: Array<[string, string, string?]>) => ({ type: "ALL", rules: [], conditions: conditions.map(([property, operator, value]) => ({ property, operator, value })) });

test("plan EQUAL free AND city_tier EQUAL metro", () => {
  assert.equal(describeSegment([{ type: "ALL", conditions: [], rules: [all(["plan", "EQUAL", "free"], ["city_tier", "EQUAL", "metro"])] }]), "plan is free and city tier is metro");
});

test("comparison, contains, set and list operators", () => {
  assert.equal(describeSegment([all(["age", "GREATER_THAN_INCLUSIVE", "18"])]), "age is at least 18");
  assert.equal(describeSegment([all(["age", "LESS_THAN", "13"])]), "age is less than 13");
  assert.equal(describeSegment([all(["email", "CONTAINS", "@corp"], ["token", "IS_SET"], ["nick", "IS_NOT_SET"])]), "email contains @corp, token is set and nick is not set");
  assert.equal(describeSegment([all(["country", "IN", "IN,US,UK"])]), "country is one of IN, US or UK");
  assert.equal(describeSegment([all(["plan", "NOT_EQUAL", "free"], ["email", "NOT_CONTAINS", "test"])]), "plan is not free and email does not contain test");
  assert.equal(describeSegment([all(["email", "REGEX", "@corp\\.com$"])]), "email matches the pattern @corp\\.com$");
});

test("PERCENTAGE_SPLIT and MODULO", () => {
  assert.equal(describeSegment([all(["", "PERCENTAGE_SPLIT", "10"])]), "the user falls in a 10% rollout");
  assert.equal(describeSegment([all(["id", "MODULO", "2|0"])]), "id divided by 2 leaves a remainder of 0");
});

test("ANY reads as either/or; NONE as not", () => {
  assert.equal(describeSegment([{ type: "ANY", conditions: all(["a", "EQUAL", "1"], ["b", "EQUAL", "2"]).conditions }]), "either a is 1 or b is 2");
  assert.equal(describeSegment([{ type: "NONE", conditions: [{ property: "status", operator: "EQUAL", value: "banned" }] }]), "status is not banned");
  assert.equal(describeSegment([{ type: "NONE", conditions: all(["a", "EQUAL", "1"], ["b", "EQUAL", "2"]).conditions }]), "not either a is 1 or b is 2");
});

test("nested groups are parenthesised only where ambiguous", () => {
  const rule = { type: "ANY", conditions: [], rules: [all(["plan", "EQUAL", "pro"], ["beta", "EQUAL", "true"]), all(["staff", "EQUAL", "true"])] };
  assert.equal(describeSegment([rule]), "either (plan is pro and beta is true) or staff is true");
  assert.equal(describeSegment([all(["plan", "EQUAL", "pro"]), { type: "ANY", conditions: all(["a", "EQUAL", "1"], ["b", "EQUAL", "2"]).conditions }]), "plan is pro and either a is 1 or b is 2");
});

test("empty rules mean everyone", () => {
  assert.equal(describeSegment([]), "everyone");
  assert.equal(describeSegment(undefined), "everyone");
});
