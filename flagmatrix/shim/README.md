# FlagMatrix Safe Shim (Java 21)

HTTP proxy in front of Flagsmith that quarantines preview traffic. The protocol is specified in
`packages/contracts/CONTRACTS.md` section 4. This is the Java port of the former TypeScript shim
(formerly `packages/shim`, removed once this one passed the end-to-end demo run), with identical behaviour.

Why Java: the team that builds and maintains FlagMatrix are Java developers; the shim is a small, dependency-light Java 21 service (JDK HttpServer + Jackson) that ships as a jlink-trimmed runtime inside the FlagMatrix image.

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
