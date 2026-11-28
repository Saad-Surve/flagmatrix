# Review of product-v2 against Saad's brief

This review covers branch `product-v2` (PR #2). For each point in the brief it says whether the point is met, gives the evidence, and lists what is still weak. "Verified" means I ran it in this sandbox or saw it pass in GitHub Actions. Anything I couldn't verify is labelled as such.

## Evidence at a glance

| Check | Result |
| :--- | :--- |
| `cd flagmatrix && npm ci && npm run build && npm run typecheck && npm test` | green: contracts 22, runner 51 (+4 opt-in browser integration tests), cli 23, studio 30 |
| `cd flagmatrix/shim && ./mvnw verify` | 20 JUnit tests green (19 behaviour + 1 schema-freshness) |
| Java vs old TS shim parity (`shim/parity/parity.mjs`) | 153 scripted requests, **0 differences** (run before the TS shim was deleted) |
| `FLAGMATRIX_IT=1 npm test -w @flagmatrix/runner` | remote browser via `playwright run-server` + `chromium.connect`: pass |
| Demo unit tests | crave-pricing 8 JUnit, crave-web 2 |
| `cd demo && docker compose up --build` + `docker compose --profile check run --rm check` | **10 passed, 3 failed, exit 1**: both planted bugs plus the phone tile, two experiment-integrity warnings, "No test data reached your experiment" (verified against Flagsmith's admin API). Reproduced 3 times here, the last after a full restart |
| Live re-run | toggled `surge_fee_banner` via the Flagsmith API → a new run started by itself within seconds (webhook → Studio) |
| Bare image, env-only (founder quickstart) | `docker run -e FLAGSMITH_API_URL=… -e FLAGSMITH_ADMIN_TOKEN=…` → `/api/setup` says connected and lists the Crave project |
| Fresh-install onboarding against real Flagsmith | connect → project → environment → app URL → flow → generate → run: 13 versions, 3 failures (Studio polish agent; screenshots in the session scratchpad) |
| GitHub Actions on PR #2 | Node, Java shim, Docker image (slim variant), **Demo end-to-end** all green |
| SDK snippets in `docs/server-side-sdks.md` | run for real against the demo shim: flagsmith-nodejs 8.1.2, flagsmith (Python) 6.7.0, flagsmith-go-client v4.4.0, flagsmith-java-client 8.6.0 / 7.4.3; plain identity → flags, `fm:slot_999:u1` → 409 |

## Part 1: FlagMatrix as a product

### 1. Separate product from demo
**Met.** The repo has two top-level folders:
- `flagmatrix/` holds the product: Java shim, runner, Studio server, CLI, contracts, Dockerfile, docs and examples.
- `demo/` holds Crave, the Java pricing service, the seeder and a compose file with Flagsmith.

Evidence:
- `flagmatrix/` builds and tests alone (CI job "Product · Node packages" uses only `flagmatrix/`).
- `demo/` uses the product only through `build: ../flagmatrix`, env vars and `demo/flagmatrix.yml`. A grep finds no product imports in `demo/`.
- Demo names (Crave, Pulse, seed files, `REPLACED_BY_SEEDER`) were removed from product code, tests and docs.

**Still weak:** The demo has no `package.json` workspace of its own. Each app installs its own dependencies, which is simple but duplicates the Node base.

### 2. The founder integration story
**Met; one item unverified.** One image, one compose block (`flagmatrix/examples/docker-compose.flagmatrix.yml`). Ports are `:4000` for the Studio and API and `:4001` for the Safe Shim.

Configuration and onboarding:
- Configuration is env-first with an optional `flagmatrix.yml`. Precedence is flag > env > yml > default, with `${VAR:-default}` interpolation.
- Validation lists every problem with its path: `flagmatrix.yml: apps[0].url: must be a URL`.
- The Studio onboarding takes project and environment pickers from the admin API. The matrix is generated from the real flags, segments and experiments, and a configured app with flows generates on first use.
- Run history and screenshots persist under `/data`.
- Both Flagsmith auth schemes work: Organisation API keys (`Api-Key`) and user tokens (`Token`). The scheme is auto-detected, with a retry on 401.

Docs (`flagmatrix/docs/`):
- quickstart
- configuration reference
- server-side SDKs (Node/Python/Go/Java, verified)
- browser-only apps
- CI usage
- cloud browsers
- security

Packaging decision (`docs/decisions/0001-shim-language.md`, `docs/design/product-v2.md` §2): one image bundling a jlink-trimmed Java 21 runtime with the Node server and Chromium. The founder's compose stays a single service. The JRE adds about 66 MB on top of a Playwright/Chromium base. A standalone `flagmatrix-shim` image (142 MB, distroless) exists for teams who want the shim next to their app.

**Unverified or weak:**
- The default **slim** image installs Chromium's system libraries with apt. That doesn't work in this sandbox (apt is blocked), so I verified locally with `--build-arg RUNTIME_BASE=playwright`, which produces a 3.8 GB image. The slim build is verified only by GitHub Actions ("Product · Docker image", green). Its final size isn't recorded; check it in the Actions log or with `docker images` locally.
- "Record a flow" is not implemented. There is a step builder (open page, click, type, check visible, check text, by `data-testid`) plus a paste-JSON fallback.
- The image is not published. `image: flagmatrix/flagmatrix:latest` in docs is marked "once published"; `build:` works today.

### 3. CLI as a proper `npx` executable
**Met.** Package `flagmatrix` (`flagmatrix/packages/cli`) bundles the contracts and runner with esbuild into one 1.2 MB file. Only `playwright` stays a real dependency.

What it offers:
- Commands: `init | plan | check | doctor`.
- `--help` on every command, `--version`, `--json` with clean stdout.
- Exit codes: 0 passed and experiment-safe; 1 a version failed or data leaked; 2 usage or config error; 3 infrastructure error.

Evidence: `npm pack` → install the tarball into an empty directory outside the repo → `npx flagmatrix --help`, `plan --matrix …` and `doctor --json` (exit 3, JSON only). CI repeats the pack and install smoke test.

**Still weak:**
- `private: true` is still set on purpose (we were told not to publish). Remove that line to publish.
- `--help` for `plan` and `init` repeats the `check` exit-code text.

### 4. The shim in Java
**Met.** Java 21 with the JDK HttpServer on virtual threads, HttpClient, Jackson and networknt json-schema-validator.
- Maven wrapper is committed.
- Every TS test was ported, and 15 more were added.
- Parity: 0 differences across 153 requests.
- The Plan is validated against `packages/contracts/schema/plan.schema.json`, generated from zod. CI fails if the schema is stale.
- The TS runner's end-to-end flow ran against the Java shim through the full demo, here and in GitHub Actions.
- The TS shim is deleted (commit `3f6bb1c`).

Measured (ADR 0001): image 142 MB (41.7 MB compressed); first 200 OK in about 0.43–0.59 s after `docker run`; idle memory 46–64 MiB (TS: 23 MiB, about 0.25 s).

**Known differences, all deliberate or harmless:**
- All `Set-Cookie` headers are forwarded; the TS shim kept only the last one, which was a bug.
- Error `detail` wording differs; codes match.
- Integer-like JSON keys keep their insertion order.

GraalVM native-image is documented as a future option.

### 5. Repo structure and quality
**Mostly met.**
- Layout is logical, and leftovers were removed: the standalone runner HTTP server, per-package Dockerfiles, the TS shim and the Caddy profile.
- `.editorconfig` added. TypeScript strict mode is the type gate.
- CONTRACTS.md was updated (§4 protocol unchanged; §5–§6 rewritten for the new server and config).
- CI covers Node build, typecheck and tests, schema freshness, CLI pack, Java `verify`, product image build plus smoke test, and the demo end to end.

**Still weak:**
- No ESLint or Prettier config yet. No existing style config existed and adding one meant mass reformatting; worth doing after the hackathon.
- Several "WIP: in-progress agent work snapshot" commits exist because a hook required everything to be committed while agents were mid-task. Squash-merging the PR hides them.

## Part 1b: the Studio for a non-technical product person
**Met; small items left.** Screenshots on real demo data:
- `flagmatrix/docs/images/studio.png`: run result
- `studio-failure.png`: failure drawer with the covering element outlined from `failure.box`
- `studio-mobile.png`: 390×844

A full fixture set (32 PNGs, every state at desktop and mobile) is in `flagmatrix/packages/studio/screenshots/`.

What it does:
- **Speaks the user's language:**
  - Flag and variant names ("Checkout flow", "Express sheet 40 %"), segment descriptions with their rules in words ("Plan is free and city tier is metro"), and segment precedence as a sentence.
  - Versions read as "Free-plan customers in metro cities · Express sheet checkout". The flow reads "Add to cart → Checkout → Place order → Order confirmed".
  - Failures are one sentence with the step and the outlined screenshot.
  - Experiment impact: "The 'Express sheet' version (40% of visitors) is broken for Free-plan customers in metro cities, so order_placed will under-count it and the experiment's result can't be trusted."
- **Safety badge:** "No test data reached your experiment — Flagsmith confirms 0 test users and 0 experiment events were stored during this run". There are honest variants for "couldn't verify" and "leaked".
- **Onboarding and empty states:** missing token (names the exact env var), Flagsmith unreachable, unauthorized. Then project → environment → app URL (with SDK guidance) → flow builder → review → run.
- **Run history.** Technical details (slot ids, traits, shim counters) sit behind a disclosure.
- **Design:** plain ES modules, no framework, system fonts, one accent colour, status colours only for status. No gradients, emoji or card soup.

**Still weak:**
- The flow summary skips unlabelled steps.
- On a phone, the experiment-impact cards push the grid below the first screen.
- One unexplained 404 shows in the browser console during a live run.
- The mobile fixture screenshots were not regenerated after the last copy change. The real-data screenshots are current.

## Part 2: the demo
**Met.** Crave was kept and Pulse dropped; the justification is in `demo/README.md`.

Three flag paths:
1. **Browser SDK, zero FlagMatrix code:** the experiment exposure (`getExperimentFlag`) and `trackEvent('order_placed')`.
2. **Node server SDK through the shim:** uses `fm:<slot>:<user>` identities.
3. **New Java pricing service:** Flagsmith Java SDK 7.4.3 through the shim, evaluating JSON remote configs for the forwarded identity.

Flagsmith features used: a running A/B/C experiment with an `order_placed` metric, JSON remote configs, three segments whose override priority matters, and descriptions on every flag and segment.

Two realistic cross-segment bugs that only the matrix catches:
- **UI:** the loyalty bar covers Place order for Free-plan metro users on Express sheet.
- **Backend:** Split Pay's minimum order is checked after the Pro discount, so Pro members can't place a Split Pay order.

Also covered:
- The experiment-integrity warning for both variants.
- A 390×844 phone tile.
- Cloud browsers through `FLAGMATRIX_BROWSER_WS_ENDPOINT` in the product runner, tested against a local `playwright run-server`.
- `cd demo && docker compose up --build` works from a clean clone (GitHub Actions demo job, green).
- `demo/DEMO_SCRIPT.md` is the 2.5-minute walkthrough.

**Still weak:**
- Sauce Labs and BrowserStack are documented but not tried; there were no credentials. Sauce Labs runs Playwright through `saucectl` and is not a direct `connect` target.
- In this sandbox the demo images need proxy build args, passed through a scratch override file that is not committed. They are a no-op elsewhere.

## Fixed during this review
- Real-Flagsmith mismatch: `feature-segments` must be listed per feature (HTTP 400 otherwise).
- A configured app now generates its versions on first use; before, it answered "no versions" in CI.
- The `check` container could not write its report into the bind mount.
- Long segment descriptions made tile sentences unreadable. Short ones are now used; long ones fall back to the rule.
- "Users users" in the impact messages.
- The webhook is now idempotent and recovers its secret, so a lost data volume no longer breaks live re-run.
- `adminToken` plus `adminTokenFile` together is now a config error instead of silently picking one.
- The CI `--wait` flag failed on one-shot services and was replaced by a health poll.
