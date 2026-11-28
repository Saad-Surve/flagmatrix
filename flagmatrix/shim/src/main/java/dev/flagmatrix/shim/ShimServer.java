package dev.flagmatrix.shim;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Owns the JDK HttpServer; one virtual thread per request. */
public final class ShimServer implements AutoCloseable {
  private final HttpServer server;
  private final ExecutorService executor;

  private ShimServer(HttpServer server, ExecutorService executor) {
    this.server = server;
    this.executor = executor;
  }

  /** @param port 0 picks a free port (tests). */
  public static ShimServer start(String upstreamBase, String host, int port) throws IOException {
    SafeShim shim = new SafeShim(upstreamBase.replaceAll("/+$", ""));
    HttpServer server = HttpServer.create(new InetSocketAddress(host, port), 1024);
    ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    server.setExecutor(executor);
    server.createContext("/", shim::handle);
    server.start();
    // Compile the Plan schema off the request path so the first PUT is not slow.
    Thread.startVirtualThread(() -> {
      try {
        Class.forName(PlanModel.class.getName());
      } catch (ClassNotFoundException ignored) {
        // cannot happen
      }
    });
    return new ShimServer(server, executor);
  }

  public int port() {
    return server.getAddress().getPort();
  }

  @Override public void close() {
    server.stop(0);
    executor.shutdownNow();
  }
}
