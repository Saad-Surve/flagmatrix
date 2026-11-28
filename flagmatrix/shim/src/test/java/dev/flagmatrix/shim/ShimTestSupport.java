package dev.flagmatrix.shim;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

/** A fake Flagsmith upstream plus a running shim, both on random ports. */
final class ShimTestSupport implements AutoCloseable {
  static final String PLAN = """
      {"runId":"test-run","matrixName":"test","strategy":"exhaustive","totalCombinations":1,
       "slots":[{"id":"slot_1","label":"Free","picks":{"persona":"free"},
         "traits":{"plan":"free","city_tier":"metro"},
         "flagOverrides":{"checkout":{"enabled":true,"value":"express"}},
         "viewport":{"id":"desktop","label":"Desktop","width":1280,"height":800,"isMobile":false},
         "baseline":true,"extra":false}]}""";

  static final String UPSTREAM_FLAGS = """
      [{"feature":{"name":"checkout"},"enabled":false,"value":"control",
        "metadata":{"experiment":{"in_experiment":true},"other":"preserved"}},
       {"feature":{"name":"another_feature"},"enabled":false,"value":null,
        "metadata":{"experiment":{"in_experiment":true}}}]""";
  static final String UPSTREAM_TRAITS = """
      [{"trait_key":"plan","trait_value":"free"}]""";
  static final String OVERRIDDEN_FLAGS = """
      [{"feature":{"name":"checkout"},"enabled":true,"value":"express","metadata":{"other":"preserved"},"feature_state_value":"express"},
       {"feature":{"name":"another_feature"},"enabled":false,"value":null,"metadata":{"experiment":{"in_experiment":true}}}]""";

  record UpstreamRequest(String method, String url, String environmentKey, String contentType, String body) {}

  final List<UpstreamRequest> requests = new CopyOnWriteArrayList<>();
  final String base;
  private final HttpServer upstream;
  private final ShimServer shim;
  private final HttpClient client = HttpClient.newHttpClient();

  /** Optional hook letting a test replace the upstream response (status, content-type, body). */
  volatile Responder responder;

  interface Responder {
    Object[] respond(String method, String url);
  }

  ShimTestSupport() throws IOException {
    upstream = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    upstream.createContext("/", (ex) -> {
      byte[] body = ex.getRequestBody().readAllBytes();
      String ct = ex.getRequestHeaders().getFirst("content-type");
      requests.add(new UpstreamRequest(ex.getRequestMethod(), ex.getRequestURI().toString(),
          ex.getRequestHeaders().getFirst("x-environment-key"), ct, new String(body, StandardCharsets.UTF_8)));
      int status = 200;
      String contentType = "application/json";
      byte[] payload;
      Responder custom = responder;
      if (custom != null) {
        Object[] r = custom.respond(ex.getRequestMethod(), ex.getRequestURI().toString());
        status = (Integer) r[0];
        contentType = (String) r[1];
        payload = ((String) r[2]).getBytes(StandardCharsets.UTF_8);
      } else {
        String text = ex.getRequestURI().toString().startsWith("/api/v1/identities/")
            ? "{\"identifier\":\"evaluated-user\",\"flags\":" + UPSTREAM_FLAGS + ",\"traits\":" + UPSTREAM_TRAITS + "}"
            : UPSTREAM_FLAGS;
        payload = text.getBytes(StandardCharsets.UTF_8);
      }
      ex.getResponseHeaders().set("Content-Type", contentType);
      ex.sendResponseHeaders(status, payload.length);
      ex.getResponseBody().write(payload);
      ex.close();
    });
    upstream.start();
    String upstreamUrl = "http://127.0.0.1:" + upstream.getAddress().getPort();
    shim = ShimServer.start(upstreamUrl + "/api/v1/", "127.0.0.1", 0);
    base = "http://127.0.0.1:" + shim.port();
  }

  HttpResponse<String> send(String method, String path, String body, String... headers) throws Exception {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(base + path));
    for (int i = 0; i < headers.length; i += 2) b.header(headers[i], headers[i + 1]);
    b.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
    return client.send(b.build(), HttpResponse.BodyHandlers.ofString());
  }

  HttpResponse<String> get(String path, String... headers) throws Exception {
    return send("GET", path, null, headers);
  }

  HttpResponse<String> registerPlan(String plan) throws Exception {
    return send("PUT", "/__flagmatrix/plan", plan, "content-type", "application/json");
  }

  HttpResponse<String> registerPlan() throws Exception {
    return registerPlan(PLAN);
  }

  JsonNode stats() throws Exception {
    return Json.parse(get("/__flagmatrix/stats").body().getBytes(StandardCharsets.UTF_8));
  }

  static JsonNode json(String text) throws IOException {
    return Json.parse(text.getBytes(StandardCharsets.UTF_8));
  }

  static List<Map.Entry<String, String>> traitPairs(JsonNode traits) {
    List<Map.Entry<String, String>> out = new ArrayList<>();
    for (JsonNode t : traits) out.add(Map.entry(t.get("trait_key").asText(), t.get("trait_value").asText()));
    return out;
  }

  @Override public void close() {
    shim.close();
    upstream.stop(0);
  }
}
