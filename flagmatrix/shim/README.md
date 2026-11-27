# FlagMatrix Safe Shim (Java 21)

HTTP proxy in front of Flagsmith that quarantines preview traffic. The protocol is specified in
`packages/contracts/CONTRACTS.md` section 4; the design is in `docs/design/product-v2.md` section 8 and
`docs/decisions/0001-shim-language.md`. This is the Java port of the former TypeScript shim
(formerly `packages/shim`, removed once this one passed parity and the end-to-end demo run), with identical behaviour (see "Parity" below).

* JDK `com.sun.net.httpserver.HttpServer` on virtual threads, `java.net.http.HttpClient` upstream
* Jackson (JSON) and networknt `json-schema-validator` (Plan validation), JUnit 5 for tests
* No framework, no reflection, no annotation processing: about 900 lines in `dev.flagmatrix.shim`

| Class | Role |
| :--- | :--- |
| `Main` | Reads the environment, starts the server, prints the startup line |
| `ShimServer` | Owns the `HttpServer` (virtual-thread executor) |
| `SafeShim` | All request logic: identification, fail-closed, control endpoints, events, transient identity translation, write blocking, CORS, proxying, stats |
| `PlanModel` | Validates a Plan against `plan.schema.json` + unique slot ids; stores the normalised plan |
| `Overrides` | Applies `flagOverrides` to Flagsmith responses (recursive) |
| `Json` | JSON helpers that print numbers and escapes like `JSON.stringify` (byte parity) |
| `PreviewIdentity`, `FormQuery` | `fm:<slot>:<id>` decoding; `URLSearchParams`-compatible query handling |

## Configuration

| Variable | Default | Meaning |
| :--- | :--- | :--- |
| `FLAGMATRIX_SHIM_PORT` | falls back to `PORT`, then `4001` | Listen port (binds `0.0.0.0`) |
| `FLAGSMITH_API_URL` | `http://localhost:8000/api/v1` | Upstream base; trailing slashes are trimmed |

Startup prints `FlagMatrix Safe Shim listening on <port>; upstream <FLAGSMITH_API_URL>`.

## Build, test, run

```bash
cd flagmatrix/shim
./mvnw -q verify                                  # compile + 20 unit tests + fat jar
java -jar target/flagmatrix-shim.jar              # FLAGMATRIX_SHIM_PORT=4001 FLAGSMITH_API_URL=...
```

The Plan JSON Schema is **not** stored in this module. `pom.xml` copies
`../packages/contracts/schema/plan.schema.json` onto the classpath at build time
(maven-resources-plugin), so the schema generated from the zod contract is the only copy.
After changing `packages/contracts/src/slot.ts` (or what it imports), regenerate and commit it:

```bash
cd flagmatrix
npm run schema --workspace @flagmatrix/contracts       # builds contracts, rewrites plan.schema.json
npm run schema:check --workspace @flagmatrix/contracts # fails if the committed file is stale
```

`SchemaFreshnessTest` runs the same check from `./mvnw verify` when Node and the built contracts are available
(skipped otherwise, e.g. inside the Docker build). Rules JSON Schema cannot express (unique slot ids) are checked in
`PlanModel`.

Tests: every test of `packages/shim/src/server.test.ts` is ported 1:1 (4 TS tests, 4 JUnit tests with the same
assertions and the same fake upstream) plus 15 extra tests for schema errors, duplicate slot ids, plan
normalisation, stats shape, fail-closed variants, events, CORS, pass-through, 502 and JS-compatible JSON output.

## Parity check against the TypeScript shim

`parity/parity.mjs` (Node, no dependencies) starts a fake Flagsmith, then replays the same 153 scripted requests
against the old TypeScript shim `node packages/shim/dist/server.js` (deleted after parity; check out commit `d40806a` to re-run the comparison) and `java -jar target/flagmatrix-shim.jar`, each with its own fake
upstream, and diffs status, response headers, response body (byte-for-byte after replacing uuids and timestamps)
and the requests each shim sent upstream. It exits 1 when anything differs.

```bash
cd flagmatrix
npm run build                                   # builds packages/shim/dist and contracts
(cd shim && ./mvnw -q -DskipTests package)
node shim/parity/parity.mjs [--verbose]         # JAVA=/path/to/java to test another runtime (e.g. the jlink JRE)
```

Normalisations and known, intentional divergences:

* `detail` strings of `invalid_plan` / `upstream_unavailable` / `shim_internal_error` are produced by zod, undici and
  Jackson respectively; only the error code and status are compared.
* Several `Set-Cookie` headers from upstream: the TS shim kept only the last (a `setHeader` loop overwrites); the Java
  shim forwards all of them. The script compares the last one.
* JS number/escape behaviour is reproduced in `Json` (`1.0` prints `1`, `1e21` prints `1e+21`, control characters as
  lowercase `\u001f`, integers above 2^53 rounded like a JS double). Integer-like object keys (`"1"`) are not
  re-ordered the way a JS object would.

## Docker

The build context must be the `flagmatrix/` directory (the schema lives in `packages/contracts/schema`):

```bash
docker build -f shim/Dockerfile -t flagmatrix-shim flagmatrix     # from the repository root
docker run -p 4001:4001 -e FLAGSMITH_API_URL=http://host.docker.internal:8000/api/v1 flagmatrix-shim
```

Stages: `build` (Maven + JDK 21, `jlink` JRE with `java.base, java.net.http, jdk.httpserver, java.logging,
java.naming, jdk.crypto.ec, jdk.unsupported` and a CDS archive of the shim's classes), `shim-runtime`
(`FROM scratch`, only `/opt/flagmatrix-shim/{jre,flagmatrix-shim.jar,shim.jsa}`), and the default
`flagmatrix-shim` (distroless `base-debian12:nonroot`, non-root, `EXPOSE 4001`).

The all-in-one product image takes the runtime from the `shim-runtime` stage:

```dockerfile
COPY --from=shim-runtime /opt/flagmatrix-shim /opt/flagmatrix-shim
# run:
/opt/flagmatrix-shim/jre/bin/java -XX:+UseSerialGC -XX:MaxRAMPercentage=50 -XX:TieredStopAtLevel=1 \
  -Xshare:auto -XX:SharedArchiveFile=/opt/flagmatrix-shim/shim.jsa -Xlog:cds=off -Xlog:cds+dynamic=off \
  -jar /opt/flagmatrix-shim/flagmatrix-shim.jar
```

Keep the jar at that exact path so the CDS archive stays valid (if it does not, the JVM just starts a bit slower).
Define `shim-runtime` from this Dockerfile with a named build context, or inline the same stages in the product
Dockerfile; both need the schema file in the context.

Behind a TLS-intercepting proxy (as in the agent sandbox) pass the truststore as a named context:
`--build-context ca=<dir> --build-arg MAVEN_OPTS=-Djavax.net.ssl.trustStore=/ca/<file> ...` (empty by default).
`Dockerfile.dockerignore` keeps the context down to `shim/pom.xml`, `shim/src` and the schema.

Image tests are skipped in the Docker build (`-DskipTests`); run `./mvnw verify` in CI.

## GraalVM native-image (future option)

The shim has no reflection of its own, but Jackson's databind and networknt's validator use some, so a native
image needs reachability metadata (the tracing agent produces it). A native binary typically starts in tens of milliseconds, idles
at a fraction of the JVM footprint, and drops the JRE (about 66 MB) from the product image. It was deliberately not done now: it adds a
second toolchain (GraalVM in CI, per-architecture builds) for a service that starts once per run. If startup or the
footprint ever matters, add a `-Pnative` Maven profile with `native-maven-plugin` and a `FROM ... native-image` stage.
