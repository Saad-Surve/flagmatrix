# Morning summary, Sat 28 Nov 2026

Saad, here is what happened overnight on `product-v2` (PR #2 → `main`, builds on #1; nothing merged).

## In one paragraph
FlagMatrix is now a product you add to an existing self-hosted Flagsmith compose as one service.
- **Packaging:** one image runs the Studio and runner on `:4000` and the new **Java 21 Safe Shim** on `:4001`.
- **Setup:** configured by env vars and an optional `flagmatrix.yml`, with first-run onboarding in the Studio.
- **Studio:** rebuilt so a product manager can read it. Real flag, segment and experiment names, one-sentence failures with the covering element outlined, what each failure means for the experiment, a plain "no test data reached your experiment" badge, and run history.
- **Repo:** split into `flagmatrix/` (product) and `demo/` (Crave plus a new Java pricing service, self-hosted Flagsmith, seeder). The demo uses the product only through its image and config.
- **Verified:** the whole thing runs end to end here and in GitHub Actions.

## Try it

```bash
git fetch origin && git checkout product-v2

# Product: build and test
cd flagmatrix && npm ci && npm run build && npm test     # contracts 22, runner 51, cli 23, studio 30
(cd shim && ./mvnw verify)                                # 20 JUnit tests

# Demo: everything, from a clean clone
cd ../demo && docker compose up --build                   # first start takes a few minutes
open http://localhost:4000                                # Studio → Crave → "Run 13 versions"
docker compose --profile check run --rm check             # CI-style: 10 passed, 3 failed, exit 1

# Founder path: bare image, no config file
docker build -t flagmatrix/flagmatrix flagmatrix/
docker run -p 4000:4000 -p 4001:4001 -e FLAGSMITH_API_URL=http://<flagsmith>:8000/api/v1 \
  -e FLAGSMITH_ADMIN_TOKEN=<token> -v fm-data:/data flagmatrix/flagmatrix
```

Read first:
- `docs/REVIEW.md`: your points one by one, with evidence and weak spots.
- `flagmatrix/README.md`, then `flagmatrix/docs/quickstart.md`.
- `demo/DEMO_SCRIPT.md`: the 2.5-minute video walkthrough.

## Decisions I made (and why)
1. **One image, two processes** (`docs/design/product-v2.md` §2). The founder's compose stays one service. The Java runtime is a jlink-trimmed JRE (~66 MB), tiny next to Chromium. A standalone `flagmatrix-shim` image also exists. The runner is no longer a separate service: the Studio embeds it, so there's one Node process and no `RUNNER_URL`.
2. **The shim is in Java 21** (ADR `flagmatrix/docs/decisions/0001-shim-language.md`).
   - It uses the JDK HttpServer, Jackson and a JSON Schema generated from the zod contracts, so there's one source of truth.
   - 0 differences against the old TS shim across 153 scripted requests. The TS shim is deleted.
   - Trade-off: about 0.5 s start and about 50 MB idle, against about 0.25 s and 23 MB for the TS shim.
3. **Config precedence is flag > env > yml > default.** Apps can come from `flagmatrix.yml` (read-only in the UI) or be created in the Studio (stored in `/data`). Both Flagsmith auth schemes work, Organisation API keys and user tokens, auto-detected.
4. **A configured app generates its versions from Flagsmith on first use.** Flags in a running experiment are always forced; others only if listed under `generate.features`. Each segment becomes a kind of visitor. The riskiest combination also gets a phone tile.
5. **Demo:** Crave was kept and Pulse dropped. One app with three flag paths (browser SDK, Node server SDK, Java server SDK) tells a better story than two shallow apps.
   - A second, backend bug was planted: Pro members can't pay with Split Pay because the minimum-order check runs after the member discount.
   - Only `checkout_flow` is forced, so the result is 13 versions rather than 23.
6. **The CLI is `flagmatrix`, bundled with esbuild.** `check --server <url> --app <id>` is the CI story against a running container. It is not published to npm (`private: true`), and the image is not pushed to Docker Hub.
7. **No auth by default; optional token.** The Studio binds wherever you publish it. `FLAGMATRIX_STUDIO_TOKEN` turns on basic/bearer auth, and the docs say not to expose the Studio publicly.

## Verified vs not
**Verified:**
- Everything in the "Evidence at a glance" table of `docs/REVIEW.md`. That includes the demo end to end three times here and once in GitHub Actions from a clean clone.
- Live re-run through the Flagsmith webhook.
- A fresh-install onboarding against real Flagsmith.
- A remote Playwright browser via `chromium.connect`.
- The four SDK snippets, run against the shim.

**Not verified here:**
- **Slim image:** the default slim image can't run apt in this sandbox. I used `RUNTIME_BASE=playwright` locally (3.8 GB); GitHub Actions built the slim one fine, but its size isn't recorded.
- **Cloud device grids:** Sauce Labs and BrowserStack were never tried (no credentials).
- **Publishing:** no npm or Docker Hub publish, as instructed.

## Open questions for you
1. **Publishing:** OK to publish `flagmatrix/flagmatrix` to Docker Hub and `flagmatrix` to npm before the deadline? The names may be taken; check first. Until then the docs say "build from the repo".
2. **Shim startup:** is about 0.5 s of shim start acceptable, or do you want the GraalVM native-image experiment (documented, not done)?
3. **Linting:** add ESLint and Prettier now (one mass-format commit) or after the hackathon?
4. **Video focus:** the demo now has two bugs. Keep both, or show only the UI one to save time?

## Recommended order for the time left (deadline Sun 29 Nov, 20:00 IST)
1. **Saturday morning:** read `docs/REVIEW.md`, run the demo (`cd demo && docker compose up --build`), and click through the Studio. Note anything that feels off (about 1 h).
2. **Decide on publishing (Q1).** If yes, push the image and update `image:` in the docs and demo (about 1 h).
3. **Squash-merge PR #2** when you're happy; the WIP snapshot commits disappear in the squash. Close #1 as superseded.
4. **Record the video** with `demo/DEMO_SCRIPT.md`. Warm up first with `docker compose --profile check run --rm check`. Allow two takes (about 2 h).
5. **Small polish if time allows:** the phone layout of the experiment cards, unlabelled steps in the flow summary, the console 404 during live runs, CLI help text for `plan` and `init`.
6. **Sunday:** submission write-up from `flagmatrix/README.md` and the video. Leave buffer; don't start new features.
