package dev.flagmatrix.shim;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

/**
 * The Safe Shim request logic. Behaviour mirrors packages/shim/src/server.ts; see CONTRACTS.md section 4.
 */
final class SafeShim {
  static final String SLOT_HEADER = "x-flagmatrix-slot";
  static final String PLAN_PATH = "/__flagmatrix/plan";
  static final String STATS_PATH = "/__flagmatrix/stats";
  static final String HEALTH_PATH = "/__flagmatrix/health";
  static final int UNKNOWN_SLOT_STATUS = 409;
  static final List<String> CORS_ALLOW_HEADERS = List.of("content-type", "x-environment-key", SLOT_HEADER);

  private static final List<Pattern> EVENT_PATH_PATTERNS = List.of(
      Pattern.compile("/v1/events/?(\\?|\\z)"), Pattern.compile("/analytics/flags/?(\\?|\\z)"));
  private static final Pattern IDENTITY_PATH = Pattern.compile("^/identities/?\\z");
  private static final Pattern FLAGS_PATH = Pattern.compile("^/flags/?\\z");
  private static final Set<String> HOP_BY_HOP = Set.of("transfer-encoding", "connection", "keep-alive", "content-encoding", "content-length");
  private static final DateTimeFormatter ISO_MILLIS = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'");
  private static final JsonNodeFactory F = JsonNodeFactory.instance;

  private final String upstreamBase;
  private final HttpClient client = HttpClient.newBuilder()
      .version(HttpClient.Version.HTTP_1_1)
      .followRedirects(HttpClient.Redirect.NORMAL)
      .connectTimeout(Duration.ofSeconds(10))
      .build();

  // --- state guarded by "this" ---
  private PlanModel activePlan;
  private long[] total = new long[3];
  private Map<String, long[]> perSlot = new LinkedHashMap<>();
  private long unknownSlotRejected;
  private String planRegisteredAt;

  private static final int EVENTS = 0;
  private static final int IDENTITIES = 1;
  private static final int WRITES = 2;

  SafeShim(String upstreamBase) {
    this.upstreamBase = upstreamBase;
  }

  // ---------------------------------------------------------------- state

  synchronized ObjectNode stats() {
    ObjectNode out = F.objectNode();
    out.put("runId", activePlan == null ? null : activePlan.runId);
    out.set("total", quarantine(total));
    ObjectNode slots = out.putObject("perSlot");
    perSlot.forEach((id, values) -> slots.set(id, quarantine(values)));
    out.put("unknownSlotRejected", unknownSlotRejected);
    out.put("planRegisteredAt", planRegisteredAt);
    return out;
  }

  private static ObjectNode quarantine(long[] v) {
    ObjectNode n = F.objectNode();
    n.put("eventBatchesBlocked", v[EVENTS]);
    n.put("identitiesForcedTransient", v[IDENTITIES]);
    n.put("writesForwarded", v[WRITES]);
    return n;
  }

  synchronized PlanModel setPlan(JsonNode input) throws PlanModel.InvalidPlanException {
    PlanModel plan = PlanModel.parse(input);
    activePlan = plan;
    total = new long[3];
    perSlot = new LinkedHashMap<>();
    for (PlanModel.Slot s : plan.slots) perSlot.put(s.id(), new long[3]);
    unknownSlotRejected = 0;
    planRegisteredAt = ZonedDateTime.now(ZoneOffset.UTC).format(ISO_MILLIS);
    return plan;
  }

  synchronized void clearPlan() {
    activePlan = null;
    total = new long[3];
    perSlot = new LinkedHashMap<>();
    unknownSlotRejected = 0;
    planRegisteredAt = null;
  }

  private synchronized PlanModel plan() {
    return activePlan;
  }

  private synchronized void count(String slotId, int key) {
    total[key]++;
    if (slotId != null && perSlot.containsKey(slotId)) perSlot.get(slotId)[key]++;
  }

  private synchronized void countUnknown() {
    unknownSlotRejected++;
  }

  // ---------------------------------------------------------------- entry point

  void handle(HttpExchange ex) throws IOException {
    Out out = new Out(ex);
    try {
      process(ex, out);
    } catch (Throwable error) {
      if (!out.sent) {
        Headers h = ex.getResponseHeaders();
        h.set("Content-Type", "application/json");
        ObjectNode body = F.objectNode();
        body.put("error", "shim_internal_error");
        body.put("detail", String.valueOf(error));
        out.write(500, Json.stringifyBytes(body));
      } else {
        ex.close();
      }
    } finally {
      ex.close();
    }
  }

  private void process(HttpExchange ex, Out out) throws IOException {
    String method = ex.getRequestMethod();
    Headers reqHeaders = ex.getRequestHeaders();
    String rawPath = ex.getRequestURI().getRawPath();
    String path = rawPath == null || rawPath.isEmpty() ? "/" : rawPath;
    String rawQuery = ex.getRequestURI().getRawQuery();
    String search = rawQuery == null || rawQuery.isEmpty() ? "" : "?" + rawQuery;
    FormQuery query = new FormQuery(rawQuery);
    String origin = nonEmpty(header(reqHeaders, "origin"));

    Headers resHeaders = ex.getResponseHeaders();
    if (origin != null) cors(resHeaders, origin, true);
    if (method.equals("OPTIONS")) {
      drain(ex);
      String requested = header(reqHeaders, "access-control-request-headers");
      resHeaders.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      resHeaders.set("Access-Control-Allow-Headers", requested != null && !requested.isEmpty() ? requested : String.join(", ", CORS_ALLOW_HEADERS));
      out.write(204, null);
      return;
    }
    if (identify(reqHeaders, query, null).error) {
      drain(ex);
      rejectUnknown(out, origin);
      return;
    }
    if (path.equals(HEALTH_PATH) && method.equals("GET")) {
      drain(ex);
      out.json(200, ok(), origin);
      return;
    }
    if (path.equals(STATS_PATH) && method.equals("GET")) {
      drain(ex);
      out.json(200, stats(), origin);
      return;
    }
    if (path.equals(PLAN_PATH) && method.equals("GET")) {
      drain(ex);
      PlanModel plan = plan();
      out.json(200, plan == null ? null : plan.json, origin);
      return;
    }
    if (path.equals(PLAN_PATH)) {
      byte[] body = ex.getRequestBody().readAllBytes();
      if (method.equals("DELETE")) {
        clearPlan();
        out.json(200, ok(), origin);
        return;
      }
      if (!method.equals("PUT")) {
        out.json(405, error("method_not_allowed"), origin);
        return;
      }
      try {
        if (body.length == 0) throw new PlanModel.InvalidPlanException("request body must be JSON");
        JsonNode input;
        try {
          input = Json.parse(body);
        } catch (IOException e) {
          throw new PlanModel.InvalidPlanException("Invalid JSON: " + e.getMessage());
        }
        PlanModel plan = setPlan(input);
        ObjectNode res = ok();
        res.put("runId", plan.runId);
        out.json(200, res, origin);
      } catch (PlanModel.InvalidPlanException e) {
        ObjectNode res = error("invalid_plan");
        res.put("detail", e.getMessage());
        out.json(400, res, origin);
      }
      return;
    }

    String pathAndQuery = path + search;
    if (EVENT_PATH_PATTERNS.stream().anyMatch((re) -> re.matcher(pathAndQuery).find())) {
      String eventIdentity = null;
      try {
        JsonNode payload = parseObject(ex.getRequestBody().readAllBytes());
        if (payload != null && payload.get("identifier") != null && payload.get("identifier").isTextual()) eventIdentity = payload.get("identifier").asText();
        else if (payload != null && payload.get("identity") != null && payload.get("identity").isTextual()) eventIdentity = payload.get("identity").asText();
      } catch (RuntimeException ignored) {
        // Event batches are quarantined even when their payload is malformed.
      }
      Identified identified = identify(reqHeaders, query, eventIdentity);
      if (identified.error) {
        rejectUnknown(out, origin);
        return;
      }
      count(identified.slotId, EVENTS);
      out.json(204, null, origin);
      return;
    }

    byte[] body = ex.getRequestBody().readAllBytes();
    JsonNode parsedBody = parseObject(body);
    String identity = parsedBody != null && parsedBody.get("identifier") != null && parsedBody.get("identifier").isTextual()
        ? parsedBody.get("identifier").asText() : null;
    Identified identified = identify(reqHeaders, query, identity);
    if (identified.error) {
      rejectUnknown(out, origin);
      return;
    }
    PlanModel plan = plan();
    PlanModel.Slot slot = identified.slotId != null && plan != null ? plan.slot(identified.slotId) : null;
    String apiPath = path.equals("/api/v1") ? "" : path.startsWith("/api/v1/") ? path.substring("/api/v1".length()) : path;
    boolean identityEndpoint = IDENTITY_PATH.matcher(apiPath).find();
    boolean flagsRequest = method.equals("GET") && FLAGS_PATH.matcher(apiPath).find();
    boolean transientEvaluation = slot != null && (identityEndpoint || flagsRequest);
    String upstreamPath = (apiPath.isEmpty() ? "/" : apiPath) + search;
    if (slot != null && !identityEndpoint && !List.of("GET", "HEAD", "OPTIONS").contains(method)) {
      ObjectNode res = error("preview_write_blocked");
      res.put("message", "Writes other than transient identity evaluation are blocked for preview slots.");
      out.json(403, res, origin);
      return;
    }

    try {
      HttpResponse<byte[]> upstream;
      if (transientEvaluation) {
        ArrayNode incoming = null;
        if (parsedBody != null && parsedBody.get("traits") instanceof ArrayNode traits) {
          incoming = F.arrayNode();
          for (JsonNode t : traits) if (isTrait(t)) {
            ObjectNode trait = incoming.addObject();
            trait.set("trait_key", t.get("trait_key"));
            trait.set("trait_value", t.get("trait_value"));
          }
        }
        ObjectNode identityBody = F.objectNode();
        identityBody.put("identifier", "fm:" + slot.id() + ":" + UUID.randomUUID());
        identityBody.put("transient", true);
        identityBody.set("traits", mergeTraits(incoming, slot.traits()));
        count(slot.id(), IDENTITIES);
        query.delete("identifier");
        query.delete("transient");
        String remaining = query.toString();
        HttpRequest.Builder b = request(upstreamBase + "/identities/" + (remaining.isEmpty() ? "" : "?" + remaining), reqHeaders, true);
        b.header("content-type", "application/json");
        b.POST(HttpRequest.BodyPublishers.ofByteArray(Json.stringifyBytes(identityBody)));
        upstream = client.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
      } else {
        HttpRequest.Builder b = request(upstreamBase + upstreamPath, reqHeaders, body.length > 0);
        boolean sendBody = body.length > 0 && !method.equals("GET") && !method.equals("HEAD");
        b.method(method, sendBody ? HttpRequest.BodyPublishers.ofByteArray(body) : HttpRequest.BodyPublishers.noBody());
        upstream = client.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
      }
      byte[] responseBuffer = decodeContentEncoding(upstream);
      Map<String, List<String>> upstreamHeaders = upstream.headers().map();
      String contentType = null;
      for (Map.Entry<String, List<String>> e : upstreamHeaders.entrySet()) {
        String key = e.getKey().toLowerCase(Locale.ROOT);
        if (HOP_BY_HOP.contains(key)) continue;
        if (key.equals("date")) continue; // the JDK server stamps its own Date header
        if (key.equals("content-type")) contentType = String.join(", ", e.getValue());
        if (key.equals("set-cookie")) {
          resHeaders.remove("Set-Cookie");
          for (String v : e.getValue()) resHeaders.add("Set-Cookie", v);
        } else resHeaders.set(e.getKey(), String.join(", ", e.getValue()));
      }
      if (origin != null) cors(resHeaders, origin, false);
      byte[] output = responseBuffer;
      if (slot != null && responseBuffer.length > 0 && isJson(contentType)) {
        try {
          JsonNode payload = Json.parse(responseBuffer);
          Overrides.apply(payload, slot.flagOverrides());
          boolean ok = upstream.statusCode() >= 200 && upstream.statusCode() < 300;
          JsonNode responseBody = payload;
          if (transientEvaluation && ok && payload.get("flags") instanceof ArrayNode flags) {
            if (flagsRequest) responseBody = flags;
            else {
              ObjectNode wrapped = F.objectNode();
              wrapped.set("flags", flags);
              JsonNode traits = payload.get("traits");
              wrapped.set("traits", traits == null || traits.isNull() ? F.arrayNode() : traits);
              responseBody = wrapped;
            }
          }
          output = Json.stringifyBytes(responseBody);
          resHeaders.set("Content-Type", "application/json; charset=utf-8");
        } catch (IOException notJson) {
          // Non-JSON response bodies remain byte-for-byte unchanged.
        }
      }
      out.write(upstream.statusCode(), method.equals("HEAD") ? null : output);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      upstreamUnavailable(out, e, origin);
    } catch (IOException | RuntimeException e) {
      if (out.sent) throw e instanceof RuntimeException r ? r : new RuntimeException(e);
      upstreamUnavailable(out, e, origin);
    }
  }

  // ---------------------------------------------------------------- identification

  private record Identified(String slotId, boolean error) {}

  private Identified identify(Headers headers, FormQuery query, String bodyIdentifier) {
    String header = header(headers, SLOT_HEADER);
    if (header != null && header.isEmpty()) return new Identified(null, true);
    String headerSlot = header;
    String identifier = bodyIdentifier != null ? bodyIdentifier : query.get("identifier");
    PreviewIdentity previewIdentity = identifier != null && !identifier.isEmpty() ? PreviewIdentity.decode(identifier) : null;
    String identitySlot = previewIdentity == null ? null : previewIdentity.slotId();
    String slotId = headerSlot != null ? headerSlot : identitySlot;
    if (identifier != null && identifier.startsWith("fm:") && previewIdentity == null) return new Identified(slotId, true);
    if (headerSlot != null && identitySlot != null && !headerSlot.equals(identitySlot)) return new Identified(headerSlot, true);
    if (slotId == null) return new Identified(null, false);
    PlanModel plan = plan();
    if (plan == null || plan.slot(slotId) == null) return new Identified(slotId, true);
    return new Identified(slotId, false);
  }

  private void rejectUnknown(Out out, String origin) throws IOException {
    countUnknown();
    ObjectNode body = error("unknown_slot");
    body.put("message", "Register a plan containing this slot before making preview requests.");
    out.json(UNKNOWN_SLOT_STATUS, body, origin);
  }

  // ---------------------------------------------------------------- helpers

  private void upstreamUnavailable(Out out, Throwable e, String origin) throws IOException {
    ObjectNode body = error("upstream_unavailable");
    body.put("detail", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
    out.json(502, body, origin);
  }

  private static ObjectNode ok() {
    ObjectNode n = F.objectNode();
    n.put("ok", true);
    return n;
  }

  private static ObjectNode error(String code) {
    ObjectNode n = F.objectNode();
    n.put("error", code);
    return n;
  }

  private static void cors(Headers h, String origin, boolean withVary) {
    h.set("Access-Control-Allow-Origin", origin);
    if (withVary) h.set("Vary", "Origin");
    h.set("Access-Control-Allow-Credentials", "true");
  }

  /** Header value as Node reports it: repeated headers are joined with ", ". Null when absent. */
  private static String header(Headers headers, String name) {
    List<String> values = headers.get(name);
    if (values == null || values.isEmpty()) return null;
    return values.size() == 1 ? values.get(0) : String.join(", ", values);
  }

  private static String nonEmpty(String s) {
    return s == null || s.isEmpty() ? null : s;
  }

  private static void drain(HttpExchange ex) throws IOException {
    ex.getRequestBody().readAllBytes();
  }

  private static JsonNode parseObject(byte[] body) {
    if (body.length == 0) return null;
    try {
      JsonNode node = Json.parse(body);
      return node.isObject() ? node : null;
    } catch (IOException e) {
      return null;
    }
  }

  private static boolean isTrait(JsonNode t) {
    if (!t.isObject()) return false;
    JsonNode key = t.get("trait_key");
    JsonNode value = t.get("trait_value");
    return key != null && key.isTextual() && value != null && (value.isTextual() || value.isNumber() || value.isBoolean());
  }

  /** The app's own traits overlaid by the slot's persona traits (slot wins, original position kept). */
  static ArrayNode mergeTraits(ArrayNode appTraits, JsonNode slotTraits) {
    Map<String, JsonNode> merged = new LinkedHashMap<>();
    if (appTraits != null) for (JsonNode t : appTraits) merged.put(t.get("trait_key").asText(), t.get("trait_value"));
    slotTraits.fields().forEachRemaining((e) -> merged.put(e.getKey(), e.getValue()));
    ArrayNode out = F.arrayNode();
    merged.forEach((k, v) -> {
      ObjectNode t = out.addObject();
      t.put("trait_key", k);
      t.set("trait_value", v);
    });
    return out;
  }

  private HttpRequest.Builder request(String url, Headers incoming, boolean hasBody) {
    HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(sanitizeUrl(url))).timeout(Duration.ofMinutes(5));
    boolean hasAccept = false;
    boolean hasContentType = false;
    for (String name : new String[] {"content-type", "accept", "x-environment-key", "authorization"}) {
      String value = header(incoming, name);
      if (value != null) {
        b.header(name, value);
        if (name.equals("content-type")) hasContentType = true;
        if (name.equals("accept")) hasAccept = true;
      }
    }
    if (!hasAccept) b.header("accept", "*/*"); // fetch() sends this default too
    if (!hasContentType && hasBody) b.header("content-type", "application/json");
    return b;
  }

  /** Percent-encodes characters java.net.URI would reject (spaces, quotes, non-ASCII...). */
  static String sanitizeUrl(String url) {
    StringBuilder sb = new StringBuilder(url.length());
    for (byte b : url.getBytes(StandardCharsets.UTF_8)) {
      int c = b & 0xff;
      if (c > 0x20 && c < 0x7f && "\"<>\\^`{|}".indexOf(c) < 0) sb.append((char) c);
      else sb.append('%').append("0123456789ABCDEF".charAt(c >> 4)).append("0123456789ABCDEF".charAt(c & 15));
    }
    return sb.toString();
  }

  private static boolean isJson(String contentType) {
    return contentType != null && (contentType.contains("application/json") || contentType.contains("+json"));
  }

  private static byte[] decodeContentEncoding(HttpResponse<byte[]> response) throws IOException {
    byte[] body = response.body();
    String encoding = response.headers().firstValue("content-encoding").orElse("").trim().toLowerCase(Locale.ROOT);
    if (body.length == 0) return body;
    if (encoding.equals("gzip")) return new GZIPInputStream(new ByteArrayInputStream(body)).readAllBytes();
    if (encoding.equals("deflate")) return new InflaterInputStream(new ByteArrayInputStream(body)).readAllBytes();
    return body;
  }

  // ---------------------------------------------------------------- response writer

  /** Writes the response once; JSON bodies get the CORS headers that TS' send() adds. */
  static final class Out {
    private final HttpExchange ex;
    boolean sent;

    Out(HttpExchange ex) {
      this.ex = ex;
    }

    void json(int status, JsonNode body, String origin) throws IOException {
      if (origin != null) cors(ex.getResponseHeaders(), origin, true);
      if (body == null) {
        write(status, null);
        return;
      }
      ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
      write(status, Json.stringifyBytes(body));
    }

    void write(int status, byte[] body) throws IOException {
      sent = true;
      boolean empty = body == null || body.length == 0 || status == 204 || status == 304 || status < 200;
      if (empty) {
        ex.sendResponseHeaders(status, -1);
      } else {
        ex.sendResponseHeaders(status, body.length);
        ex.getResponseBody().write(body);
      }
    }
  }
}
