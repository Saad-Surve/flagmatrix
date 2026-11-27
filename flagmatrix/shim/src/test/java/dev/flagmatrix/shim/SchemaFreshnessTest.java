package dev.flagmatrix.shim;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/**
 * The committed plan.schema.json must match what the zod Plan contract generates. Runs
 * `node gen-schema.mjs --check` when Node and the built contracts (packages/contracts/dist) exist,
 * and is skipped otherwise (for example inside the Docker build).
 */
class SchemaFreshnessTest {
  @Test void committedPlanSchemaIsNotStale() throws Exception {
    Path contracts = Path.of("..", "packages", "contracts").toAbsolutePath().normalize();
    assumeTrue(Files.exists(contracts.resolve("dist/index.js")), "contracts are not built");
    Process probe;
    try {
      probe = new ProcessBuilder("node", "--version").redirectErrorStream(true).start();
    } catch (java.io.IOException e) {
      assumeTrue(false, "node is not installed");
      return;
    }
    probe.getInputStream().readAllBytes();
    assumeTrue(probe.waitFor() == 0, "node is not usable");
    Process check = new ProcessBuilder("node", "scripts/gen-schema.mjs", "--check")
        .directory(contracts.toFile()).redirectErrorStream(true).start();
    String output = new String(check.getInputStream().readAllBytes());
    assertEquals(true, check.waitFor(60, TimeUnit.SECONDS), "node timed out");
    assertEquals(0, check.exitValue(), output);
  }
}
