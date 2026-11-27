# 0001. The Safe Shim is written in Java 21

* Status: accepted
* Scope: `flagmatrix/shim/` (replaces `flagmatrix/packages/shim`)

## Context

The Safe Shim is the HTTP proxy that sits between the app under test and Flagsmith. It identifies the preview slot of
each request, evaluates flags on a transient identity with the slot's traits, applies flag overrides, blocks events and
writes, and fails closed on unknown slots (`CONTRACTS.md` section 4). It is the part of FlagMatrix that has to be
trusted not to leak preview traffic into production Flagsmith data, so people other than its original author must be
able to read, change and operate it.

Until now it was TypeScript (about 330 lines on `node:http` and `fetch`), like the rest of the monorepo. The team that
will own the product are Java developers. They already work with Flagsmith through its first-class Java SDK, run JVM
services, and review Java daily; they do not maintain Node services. The runner, Studio and CLI stay in TypeScript
because they drive Playwright, whose Node API is the primary one.

## Decision

Rewrite the shim in **Java 21** (`flagmatrix/shim/`, package `dev.flagmatrix.shim`), with behaviour identical to the
TypeScript version. The decisive reason is team ownership: the people who will carry the shim for years can read,
debug, profile and extend it in their own language and tooling (IDE, Maven, JUnit, their usual CI and dependency
scanning), instead of it being a small Node island nobody on the team owns.

The implementation is deliberately small and framework-free: the JDK `HttpServer` on virtual threads,
`java.net.http.HttpClient`, Jackson, and networknt `json-schema-validator`. The zod contracts stay the source of truth:
`npm run schema --workspace @flagmatrix/contracts` generates `packages/contracts/schema/plan.schema.json`, which the
Java build copies onto its classpath; cross-field rules that JSON Schema cannot express (unique slot ids) are checked
in code. Equivalence is enforced rather than hoped for: all TS tests are ported, and `shim/parity/parity.mjs` replays
153 scripted requests against both implementations and diffs status, headers, bodies and upstream requests (0
differences at the time of writing).

## Alternatives considered

* **Keep TypeScript.** Zero migration cost, shares the zod contracts directly, and is the smallest and fastest to
  start (see numbers). Rejected because the owning team would not be able to maintain it comfortably; the migration is a
  one-off of a few hundred lines and the parity script bounds the risk.
* **Go.** Tiny static binary, fast start, easy concurrency. Judged overkill for this team: it adds a third language
  and toolchain that nobody on the team uses, for a proxy whose performance needs are modest (one test run at a time,
  tens of concurrent browser contexts). Java gives the same ownership benefit without introducing another stack.
* **A Spring Boot / Quarkus service.** More structure than a 900-line proxy needs and a much larger image and startup
  cost; the JDK's own server is sufficient and keeps the code easy to audit.

## Consequences

**Measured** (this repository, Linux x86-64, Docker 29, shim image built from `shim/Dockerfile`; the TS shim run
with `node:22-bookworm-slim` mounting the built `packages/shim/dist`; numbers from a single host, so treat them as
orders of magnitude):

| | Java shim (`flagmatrix-shim`) | TypeScript shim (node:22-bookworm-slim) |
| :--- | :--- | :--- |
| Standalone image, on disk | 142 MB (41.7 MB compressed) | 326 MB base image alone, plus the app |
| Runtime payload (`shim-runtime` stage) | 84 MB: jlink JRE 66 MB, jar 3.4 MB, CDS archive 15 MB | not applicable (needs Node) |
| `docker run` to first `200` on `/__flagmatrix/health` | about 430-590 ms | about 230-260 ms (one cold run 500 ms) |
| Process start to "listening" (in container) | about 230-300 ms | about 100 ms (bare process, no container) |
| Idle memory (`docker stats --no-stream`) | 46-64 MiB | 23 MiB |
| Memory after a plan and 300 requests | 85 MiB | 28 MiB |
| Behaviour differences | none intended; one deliberate improvement: all upstream `Set-Cookie` headers are forwarded | reference |

(Baseline for context: `docker run busybox true` takes about 250 ms on this host, so most of the TS number is
container start-up, and the JVM adds roughly 250 ms on top. The CDS archive, serial GC and tiered-stop flags in the
entrypoint are what keep it there.)

* **Trade-offs we accept.** A JVM costs about 2-3x the memory and about 2x the cold start of Node for this workload. The
  shim starts once per run and the numbers are small in absolute terms (under 100 MiB, half a second), so this does not
  affect users. In return we get team ownership, Java tooling and dependency governance, and virtual threads that make
  blocking upstream calls simple.
* **Two sources to keep in sync, mitigated.** The Plan contract now exists as zod (TS) and JSON Schema (Java).
  The schema is generated, committed, copied (never edited) into the Java build, and `schema:check` /
  `SchemaFreshnessTest` fail when it is stale. Behaviour that is not in the schema (identity decoding, event path
  patterns, CORS header list) is duplicated by hand in `SafeShim` / `PreviewIdentity`; the parity script is the safety
  net, and it should be re-run whenever `protocol.ts` or `identity.ts` change. The TypeScript shim can be deleted
  once CI runs the parity script one last time, or kept as the reference until then.
* **Language mix.** The repository now needs both Node and a JDK to build the whole product (Maven wrapper committed;
  no global Maven required).
* **Packaging.** One product image bundling a `jlink`-trimmed JRE, plus an optional standalone `flagmatrix-shim` image
  for teams that want to run the shim next to their app. The founder's compose stays a single service
  (`docker compose up` starts the Studio, the embedded runner and the shim in one container), which is the simplest
  possible start for a non-technical user. A `jlink` runtime adds only tens of MB (84 MB of payload including a
  15 MB class-data archive, and the JRE alone is 66 MB) on top of a Playwright base image of roughly 1.5 GB, so bundling
  costs about 5%, whereas two images would require compose, networking and health ordering between two containers for
  every user. The Java build is a separate Docker stage (`shim-runtime`) that the product Dockerfile
  copies from (`COPY --from=shim-runtime /opt/flagmatrix-shim /opt/flagmatrix-shim`), so it stays one source of truth
  for both images.
* **Future option: GraalVM native-image.** Would remove the JRE and cut start-up and memory to near the Node numbers,
  at the cost of a second toolchain and reachability metadata for Jackson and the validator. Not needed today; revisit if
  the shim is deployed as a long-lived sidecar where footprint matters. See `shim/README.md`.
