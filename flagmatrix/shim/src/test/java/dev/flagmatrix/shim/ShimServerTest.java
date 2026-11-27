package dev.flagmatrix.shim;

import static dev.flagmatrix.shim.ShimTestSupport.OVERRIDDEN_FLAGS;
import static dev.flagmatrix.shim.ShimTestSupport.UPSTREAM_FLAGS;
import static dev.flagmatrix.shim.ShimTestSupport.UPSTREAM_TRAITS;
import static dev.flagmatrix.shim.ShimTestSupport.json;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Ports of packages/shim/src/server.test.ts plus extra edge cases. */
class ShimServerTest {
  private ShimTestSupport t;

  @BeforeEach void setUp() throws Exception {
    t = new ShimTestSupport();
  }

  @AfterEach void tearDown() {
    t.close();
  }

  // ---- ported from server.test.ts -------------------------------------------------

  @Test void shimValidatesPlansRejectsUnknownSlotsAndQuarantinesSlotEvents() throws Exception {
    assertEquals(400, t.registerPlan("{}").statusCode());
    assertEquals(200, t.registerPlan().statusCode());
    assertEquals(409, t.get("/api/v1/flags/", "x-flagmatrix-slot", "slot_99").statusCode());
    assertEquals(204, t.send("POST", "/api/v1/events/", "{}", "x-flagmatrix-slot", "slot_1").statusCode());
    assertEquals(403, t.send("POST", "/api/v1/some-write/", "{}", "x-flagmatrix-slot", "slot_1").statusCode());
    assertEquals(List.of(), t.requests);
    JsonNode stats = t.stats();
    assertEquals(1, stats.at("/total/eventBatchesBlocked").asInt());
    assertEquals(1, stats.at("/perSlot/slot_1/eventBatchesBlocked").asInt());
    assertEquals(1, stats.get("unknownSlotRejected").asInt());
  }

  @Test void slotFlagsGetUsesTransientIdentityEvaluationAndReturnsTheOverriddenFlagsArray() throws Exception {
    assertEquals(200, t.registerPlan().statusCode());
    HttpResponse<String> response = t.get("/api/v1/flags/", "x-flagmatrix-slot", "slot_1", "x-environment-key", "sdk-env");
    assertEquals(200, response.statusCode());
    assertEquals(json(OVERRIDDEN_FLAGS), json(response.body()));
    assertEquals(1, t.requests.size());
    ShimTestSupport.UpstreamRequest request = t.requests.get(0);
    assertEquals("POST", request.method());
    assertEquals("/api/v1/identities/", request.url());
    assertEquals("application/json", request.contentType());
    assertEquals("sdk-env", request.environmentKey());
    JsonNode body = json(request.body());
    assertTrue(body.get("identifier").asText().matches("^fm:slot_1:.+"));
    assertEquals(true, body.get("transient").asBoolean());
    assertEquals(List.of(Map.entry("plan", "free"), Map.entry("city_tier", "metro")), ShimTestSupport.traitPairs(body.get("traits")));
  }

  @Test void slotIdentityGetAndPostReturnFlagsAndTraitsAfterTransientEvaluation() throws Exception {
    assertEquals(200, t.registerPlan().statusCode());
    HttpResponse<String> get = t.get("/api/v1/identities/?identifier=fm%3Aslot_1%3Auser-7");
    assertEquals(200, get.statusCode());
    JsonNode expected = json("{\"flags\":" + OVERRIDDEN_FLAGS + ",\"traits\":" + UPSTREAM_TRAITS + "}");
    assertEquals(expected, json(get.body()));

    HttpResponse<String> post = t.send("POST", "/api/v1/identities/",
        "{\"identifier\":\"user-7\",\"traits\":[{\"trait_key\":\"plan\",\"trait_value\":\"pro\"},{\"trait_key\":\"city\",\"trait_value\":\"west\"}]}",
        "content-type", "application/json", "x-flagmatrix-slot", "slot_1");
    assertEquals(200, post.statusCode());
    assertEquals(expected, json(post.body()));
    assertEquals(2, t.requests.size());
    JsonNode[] bodies = new JsonNode[2];
    for (int i = 0; i < 2; i++) {
      ShimTestSupport.UpstreamRequest request = t.requests.get(i);
      assertEquals("POST", request.method());
      assertEquals("/api/v1/identities/", request.url());
      bodies[i] = json(request.body());
      assertTrue(bodies[i].get("identifier").asText().matches("^fm:slot_1:.+"));
      assertEquals(true, bodies[i].get("transient").asBoolean());
    }
    assertEquals(List.of(Map.entry("plan", "free"), Map.entry("city_tier", "metro")), ShimTestSupport.traitPairs(bodies[0].get("traits")));
    assertEquals(List.of(Map.entry("plan", "free"), Map.entry("city", "west"), Map.entry("city_tier", "metro")), ShimTestSupport.traitPairs(bodies[1].get("traits")));
    JsonNode stats = t.stats();
    assertEquals(2, stats.at("/total/identitiesForcedTransient").asInt());
    assertEquals(0, stats.at("/total/writesForwarded").asInt());
  }

  @Test void requestsWithoutASlotPassThroughUnchangedWhileAPlanIsActive() throws Exception {
    assertEquals(200, t.registerPlan().statusCode());
    HttpResponse<String> response = t.get("/api/v1/flags/?format=json", "x-environment-key", "sdk-env");
    assertEquals(200, response.statusCode());
    assertEquals(Json.stringify(json(UPSTREAM_FLAGS)), response.body().isEmpty() ? "" : Json.stringify(json(response.body())));
    assertEquals(List.of(new ShimTestSupport.UpstreamRequest("GET", "/api/v1/flags/?format=json", "sdk-env", null, "")), t.requests);
  }

  // ---- additional coverage --------------------------------------------------------

  @Test void rejectsSchemaViolationsWithInvalidPlanDetail() throws Exception {
    t.registerPlan();
    String bad = ShimTestSupport.PLAN.replace("\"slot_1\"", "\"first\"");
    HttpResponse<String> response = t.registerPlan(bad);
    assertEquals(400, response.statusCode());
    JsonNode body = json(response.body());
    assertEquals("invalid_plan", body.get("error").asText());
    assertTrue(body.get("detail").asText().contains("slot_"), body.get("detail").asText());
    // a failed PUT keeps the previous plan
    assertEquals("test-run", t.stats().get("runId").asText());
    assertEquals(400, t.registerPlan("").statusCode());
    assertEquals(400, t.registerPlan("not json").statusCode());
    assertEquals(400, t.registerPlan(ShimTestSupport.PLAN.replace("\"strategy\":\"exhaustive\"", "\"strategy\":\"random\"")).statusCode());
    assertEquals(400, t.registerPlan(ShimTestSupport.PLAN.replace("\"totalCombinations\":1", "\"totalCombinations\":0")).statusCode());
    assertEquals(400, t.registerPlan(ShimTestSupport.PLAN.replaceAll("(?s)\"slots\":\\[.*\\]\\}$", "\"slots\":[]}")).statusCode());
  }

  @Test void rejectsDuplicateSlotIds() throws Exception {
    String slot = json(ShimTestSupport.PLAN).get("slots").get(0).toString();
    String duplicated = ShimTestSupport.PLAN.replaceAll("(?s)\"slots\":\\[.*\\]\\}$", "\"slots\":[" + slot + "," + slot + "]}");
    HttpResponse<String> response = t.registerPlan(duplicated);
    assertEquals(400, response.statusCode());
    JsonNode body = json(response.body());
    assertEquals("invalid_plan", body.get("error").asText());
    assertTrue(body.get("detail").asText().contains("duplicate slot id \"slot_1\""));
  }

  @Test void planEndpointReturnsNormalisedPlanAndSupportsDelete() throws Exception {
    HttpResponse<String> empty = t.get("/__flagmatrix/plan");
    assertEquals(200, empty.statusCode());
    assertEquals("", empty.body());
    // defaults are filled in, unknown keys stripped, like zod's Plan.parse
    String minimal = ShimTestSupport.PLAN
        .replace(",\"isMobile\":false", "").replaceAll(",\\s*\"baseline\":true,\"extra\":false", "")
        .replace("\"runId\"", "\"unknownKey\":1,\"runId\"");
    assertEquals(200, t.registerPlan(minimal).statusCode());
    JsonNode plan = json(t.get("/__flagmatrix/plan").body());
    assertEquals(false, plan.at("/slots/0/baseline").asBoolean());
    assertEquals(false, plan.at("/slots/0/extra").asBoolean());
    assertEquals(false, plan.at("/slots/0/viewport/isMobile").asBoolean());
    assertTrue(!plan.has("unknownKey"));
    assertEquals(List.of("runId", "matrixName", "strategy", "totalCombinations", "slots"), List.copyOf(fieldNames(plan)));
    assertEquals(200, t.send("DELETE", "/__flagmatrix/plan", null).statusCode());
    assertEquals("", t.get("/__flagmatrix/plan").body());
    assertEquals(405, t.send("POST", "/__flagmatrix/plan", "{}").statusCode());
    assertEquals(405, t.send("PATCH", "/__flagmatrix/plan", "{}").statusCode());
  }

  @Test void putPlanResetsStats() throws Exception {
    t.registerPlan();
    t.send("POST", "/api/v1/events/", "{}", "x-flagmatrix-slot", "slot_1");
    assertEquals(1, t.stats().at("/total/eventBatchesBlocked").asInt());
    t.registerPlan();
    JsonNode stats = t.stats();
    assertEquals(0, stats.at("/total/eventBatchesBlocked").asInt());
    assertEquals(0, stats.at("/perSlot/slot_1/eventBatchesBlocked").asInt());
    assertEquals(0, stats.get("unknownSlotRejected").asInt());
    assertTrue(stats.get("planRegisteredAt").asText().matches("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z"));
  }

  @Test void statsShapeWithoutPlan() throws Exception {
    assertEquals(json("{\"runId\":null,\"total\":{\"eventBatchesBlocked\":0,\"identitiesForcedTransient\":0,\"writesForwarded\":0},"
        + "\"perSlot\":{},\"unknownSlotRejected\":0,\"planRegisteredAt\":null}"), t.stats());
    assertEquals("{\"ok\":true}", t.get("/__flagmatrix/health").body());
  }

  @Test void failsClosedOnMalformedEmptyAndMismatchedSlotIdentification() throws Exception {
    t.registerPlan();
    assertEquals(409, t.get("/api/v1/identities/?identifier=fm:bogus").statusCode());
    assertEquals(409, t.get("/api/v1/identities/?identifier=fm:slot_1:").statusCode());
    assertEquals(409, t.get("/api/v1/flags/", "x-flagmatrix-slot", "").statusCode());
    assertEquals(409, t.get("/api/v1/identities/?identifier=fm:slot_1:u", "x-flagmatrix-slot", "slot_2").statusCode());
    assertEquals(409, t.get("/api/v1/identities/?identifier=fm:slot_9:u").statusCode());
    assertEquals(409, t.send("POST", "/api/v1/identities/", "{\"identifier\":\"fm:slot_9:u\"}").statusCode());
    assertEquals(409, t.send("POST", "/api/v1/events/", "{\"identifier\":\"fm:slot_9:u\"}").statusCode());
    assertEquals(409, t.get("/__flagmatrix/stats", "x-flagmatrix-slot", "slot_9").statusCode());
    JsonNode body = json(t.get("/api/v1/flags/", "x-flagmatrix-slot", "slot_9").body());
    assertEquals("unknown_slot", body.get("error").asText());
    assertEquals(8, t.stats().get("unknownSlotRejected").asInt() - 1);
    assertEquals(List.of(), t.requests);
  }

  @Test void unknownSlotWithoutAnyPlanIsRejected() throws Exception {
    assertEquals(409, t.get("/api/v1/flags/", "x-flagmatrix-slot", "slot_1").statusCode());
    assertEquals(1, t.stats().get("unknownSlotRejected").asInt());
  }

  @Test void eventsAreBlockedWithoutASlotAndOnAnalyticsPaths() throws Exception {
    t.registerPlan();
    assertEquals(204, t.send("POST", "/v1/events/", "not json").statusCode());
    assertEquals(204, t.send("POST", "/analytics/flags/?x=1", "{}", "x-flagmatrix-slot", "slot_1").statusCode());
    assertEquals(204, t.send("POST", "/other/v1/events", "{\"identity\":\"fm:slot_1:u\"}").statusCode());
    JsonNode stats = t.stats();
    assertEquals(3, stats.at("/total/eventBatchesBlocked").asInt());
    assertEquals(2, stats.at("/perSlot/slot_1/eventBatchesBlocked").asInt());
    assertEquals(List.of(), t.requests);
  }

  @Test void corsPreflightReflectsRequestedHeaders() throws Exception {
    HttpResponse<String> preflight = t.send("OPTIONS", "/api/v1/flags/", null,
        "origin", "http://localhost:3000", "access-control-request-headers", "x-custom, content-type");
    assertEquals(204, preflight.statusCode());
    assertEquals("http://localhost:3000", preflight.headers().firstValue("access-control-allow-origin").orElseThrow());
    assertEquals("Origin", preflight.headers().firstValue("vary").orElseThrow());
    assertEquals("true", preflight.headers().firstValue("access-control-allow-credentials").orElseThrow());
    assertEquals("GET, POST, PUT, PATCH, DELETE, OPTIONS", preflight.headers().firstValue("access-control-allow-methods").orElseThrow());
    assertEquals("x-custom, content-type", preflight.headers().firstValue("access-control-allow-headers").orElseThrow());
    HttpResponse<String> minimal = t.send("OPTIONS", "/api/v1/flags/", null, "origin", "http://localhost:3000");
    assertEquals("content-type, x-environment-key, x-flagmatrix-slot", minimal.headers().firstValue("access-control-allow-headers").orElseThrow());
    HttpResponse<String> health = t.get("/__flagmatrix/health", "origin", "http://a.example");
    assertEquals("http://a.example", health.headers().firstValue("access-control-allow-origin").orElseThrow());
    HttpResponse<String> proxied = t.get("/api/v1/flags/", "origin", "http://a.example");
    assertEquals("http://a.example", proxied.headers().firstValue("access-control-allow-origin").orElseThrow());
    assertEquals("true", proxied.headers().firstValue("access-control-allow-credentials").orElseThrow());
  }

  @Test void nonJsonResponsesAreForwardedByteForByteForSlotsToo() throws Exception {
    t.registerPlan();
    t.responder = (method, url) -> new Object[] {200, "text/plain", "hello\n\u00e9 world"};
    HttpResponse<String> response = t.get("/api/v1/something/", "x-flagmatrix-slot", "slot_1");
    assertEquals("hello\n\u00e9 world", response.body());
    assertEquals("text/plain", response.headers().firstValue("content-type").orElseThrow());
  }

  @Test void upstreamStatusAndHeadersAreCopiedAndPathPrefixIsStripped() throws Exception {
    t.responder = (method, url) -> new Object[] {418, "application/json", "{\"teapot\":1.0}"};
    HttpResponse<String> response = t.get("/api/v1/flags/?a=1&b=2");
    assertEquals(418, response.statusCode());
    assertEquals("{\"teapot\":1.0}", response.body());
    t.get("/other/path");
    t.get("/api/v1");
    assertEquals(List.of("/api/v1/flags/?a=1&b=2", "/api/v1/other/path", "/api/v1/"), t.requests.stream().map(ShimTestSupport.UpstreamRequest::url).toList());
  }

  @Test void upstreamFailureReturns502() throws Exception {
    t.close();
    try (ShimServer dead = ShimServer.start("http://127.0.0.1:1/api/v1", "127.0.0.1", 0)) {
      t = new ShimTestSupport();
      HttpResponse<String> response = java.net.http.HttpClient.newHttpClient().send(
          java.net.http.HttpRequest.newBuilder(java.net.URI.create("http://127.0.0.1:" + dead.port() + "/api/v1/flags/")).build(),
          HttpResponse.BodyHandlers.ofString());
      assertEquals(502, response.statusCode());
      assertEquals("upstream_unavailable", json(response.body()).get("error").asText());
    }
  }

  @Test void slotWritesAreBlockedButUnslottedWritesPassThrough() throws Exception {
    t.registerPlan();
    HttpResponse<String> blocked = t.send("PUT", "/api/v1/things/", "{}", "x-flagmatrix-slot", "slot_1");
    assertEquals(403, blocked.statusCode());
    assertEquals("preview_write_blocked", json(blocked.body()).get("error").asText());
    assertEquals(200, t.send("POST", "/api/v1/things/", "{\"a\":1}", "content-type", "text/plain").statusCode());
    assertEquals("{\"a\":1}", t.requests.get(0).body());
    assertEquals("text/plain", t.requests.get(0).contentType());
  }

  @Test void queryIdentifierAndTransientAreStrippedFromTheForwardedIdentityRequest() throws Exception {
    t.registerPlan();
    t.get("/api/v1/identities/?identifier=fm:slot_1:u&transient=false&environment=x%20y&z=1+2");
    assertEquals("/api/v1/identities/?environment=x+y&z=1+2", t.requests.get(0).url());
  }

  @Test void jsonNumbersAreFormattedLikeJavaScript() {
    assertEquals("1", Json.jsNumber(1.0));
    assertEquals("1.5", Json.jsNumber(1.5));
    assertEquals("1e+21", Json.jsNumber(1e21));
    assertEquals("1e-7", Json.jsNumber(1e-7));
    assertEquals("0.000001", Json.jsNumber(1e-6));
    assertEquals("123456789012345680000", Json.jsNumber(1.2345678901234568e20));
    assertEquals("-0.1", Json.jsNumber(-0.1));
    ObjectNode node = new com.fasterxml.jackson.databind.node.ObjectNode(com.fasterxml.jackson.databind.node.JsonNodeFactory.instance);
    node.put("a", 2.0).put("c", "\u001f/\u00e9\u007f");
    assertEquals("{\"a\":2,\"c\":\"\\u001f/\u00e9\u007f\"}", Json.stringify(node));
  }

  private static List<String> fieldNames(JsonNode node) {
    java.util.ArrayList<String> names = new java.util.ArrayList<>();
    node.fieldNames().forEachRemaining(names::add);
    return names;
  }
}
