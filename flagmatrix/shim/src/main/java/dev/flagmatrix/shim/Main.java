package dev.flagmatrix.shim;

import java.io.IOException;

/** java -jar flagmatrix-shim.jar */
public final class Main {
  private Main() {}

  public static void main(String[] args) throws IOException {
    String portValue = firstNonNull(System.getenv("FLAGMATRIX_SHIM_PORT"), System.getenv("PORT"), "4001");
    int port = Integer.parseInt(portValue.trim());
    String upstream = firstNonNull(System.getenv("FLAGSMITH_API_URL"), "http://localhost:8000/api/v1");
    ShimServer server = ShimServer.start(upstream, "0.0.0.0", port);
    System.out.println("FlagMatrix Safe Shim listening on " + server.port() + "; upstream " + upstream);
    Runtime.getRuntime().addShutdownHook(new Thread(server::close));
  }

  private static String firstNonNull(String... values) {
    for (String v : values) if (v != null) return v;
    return null;
  }
}
