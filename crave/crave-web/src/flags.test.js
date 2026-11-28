import test from "node:test";
import assert from "node:assert/strict";
import { encodePreviewIdentity, fromFlags, identityFor } from "./flags.js";

test("preview tiles get fm:<slot>:<user> identities", () => {
  assert.equal(encodePreviewIdentity("slot_3", "u1"), "fm:slot_3:u1");
  assert.equal(identityFor({ slot: "slot_3", userId: "u1" }), "fm:slot_3:u1");
  assert.equal(identityFor({ slot: null, userId: "u1" }), "u1");
});

test("unknown checkout variants fall back to classic", () => {
  const flags = { getFlag: (name) => (name === "checkout_flow" ? { enabled: true, value: "mystery" } : { enabled: false, value: null }) };
  assert.equal(fromFlags(flags).checkoutFlow, "classic");
  assert.equal(fromFlags(null).checkoutFlow, "classic");
});
