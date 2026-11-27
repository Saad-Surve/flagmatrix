package dev.crave.pricing;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import dev.crave.pricing.Models.*;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.Executors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class Main {
  private static final Logger log = LoggerFactory.getLogger(Main.class);
  private static final ObjectMapper JSON = new ObjectMapper();

  public static void main(String[] args) throws IOException {
    int port = Integer.parseInt(env("PORT", "8080"));
    String seedFile = env("FLAGMATRIX_SEED_FILE", "");
    FlagSource flags = new FlagSource(
        env("FLAGSMITH_API_URL", "http://localhost:8000/api/v1"),
        env("FLAGSMITH_ENVIRONMENT_KEY", ""),
        seedFile.isBlank() ? null : Path.of(seedFile));
    PricingEngine engine = new PricingEngine();

    HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);
    server.setExecutor(Executors.newFixedThreadPool(8));
    server.createContext("/health", ex -> respond(ex, 200, Map.of("status", "ok")));
    server.createContext("/quote", ex -> {
      if (!"POST".equals(ex.getRequestMethod())) {
        respond(ex, 405, Map.of("error", "method_not_allowed"));
        return;
      }
      try {
        QuoteRequest request = JSON.readValue(ex.getRequestBody(), QuoteRequest.class);
        if (request.identity() == null || request.identity().isBlank()) {
          respond(ex, 400, Map.of("error", "identity_required", "message", "identity is required"));
          return;
        }
        PricingFlags evaluated = flags.evaluate(request.identity(), request.traits());
        Quote quote = engine.quote(request, evaluated);
        respond(ex, 200, quote);
      } catch (QuoteException e) {
        log.warn("quote rejected code={} message={}", e.code, e.getMessage());
        respond(ex, 422, Map.of("error", e.code, "message", e.getMessage()));
      } catch (Exception e) {
        log.error("quote failed", e);
        respond(ex, 400, Map.of("error", "bad_request", "message", String.valueOf(e.getMessage())));
      }
    });
    server.start();
    log.info("crave-pricing listening on {}", port);
  }

  private static void respond(HttpExchange ex, int status, Object body) throws IOException {
    byte[] bytes = JSON.writeValueAsString(body).getBytes(StandardCharsets.UTF_8);
    ex.getResponseHeaders().set("content-type", "application/json; charset=utf-8");
    ex.sendResponseHeaders(status, bytes.length);
    try (var out = ex.getResponseBody()) {
      out.write(bytes);
    }
  }

  private static String env(String name, String fallback) {
    String value = System.getenv(name);
    return value == null || value.isBlank() ? fallback : value;
  }
}
