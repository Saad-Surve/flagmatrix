# FlagMatrix

**See every feature-flag × user-segment version of your app side by side, click through it in all of them at once, and find out in plain English which combination breaks — without polluting your Flagsmith experiment data.**

Built on open-source, self-hosted [Flagsmith](https://github.com/Flagsmith/flagsmith) for Toggle Wars (Track 03).

When you run flags and experiments, your app is not one app any more: it is every combination of variant × segment. FlagMatrix reads that space from a `matrix.json`, opens each combination in its own isolated browser, replays a flow (e.g. checkout) across all of them, and shows the result as a live grid. The same engine runs headless as a CI gate.

```
Free Metro · Express Sheet   ✗  "Loyalty upsell bar covers Place Order button."
every other tile              ✓  order confirmed
Experiment-Safe · 8 event batches blocked · 0 QA writes   (verified against Flagsmith)
```

## Quick start (zero setup)

Requirements: Docker with Compose v2. Nothing else.

```sh
docker compose up --build
```

On first boot this starts self-hosted Flagsmith and **seeds it automatically** — no keys to copy:

| What | Where |
| :--- | :--- |
| FlagMatrix Studio (the grid) | <http://localhost:4000> |
| Crave demo app | <http://localhost:3000> (switch user type from the top bar) |
| Pulse demo app (browser-only, zero FlagMatrix code) | <http://localhost:3001> |
| Flagsmith dashboard | <http://localhost:8000> · `admin@flagmatrix.local` / `flagmatrix-demo` |
| Safe Shim / runner APIs | <http://localhost:4001/__flagmatrix/health> · <http://localhost:4002/api/state> |

Open the Studio, pick **Crave** or **Pulse**, and press **Run**. Then change a flag or segment override in the Flagsmith dashboard and watch the grid re-run by itself.

Run the same check headless (exit code `1` because the demo bug is real):

```sh
docker compose --profile check run --rm flagmatrix-check
open flagmatrix-report/flagmatrix-report.html
```

Stop with `Ctrl+C`; `docker compose down` removes the containers (add `-v` to also wipe Flagsmith's database).

## What gets seeded

`infra/seeder/` runs on every `docker compose up` and is idempotent:

1. `flagsmith-bootstrap` creates the demo admin and an API token (`admin_token.py`, run with `manage.py shell`).
2. `seeder` (`seed.mjs`) creates, via the Flagsmith REST API:
   - organisation **FlagMatrix Demo** → project **Crave** → environment **Development**
   - segments `free_metro_users` (`plan = free` AND `city_tier = metro`), `vip_beta` (`beta_opt_in = true`), `pro_members` (`plan = pro`)
   - `checkout_flow` multivariate flag: `classic` 40% / `express_sheet` 40% / `split_pay` 20%
   - `delivery_eta_mode` JSON remote config with segment overrides (Express `{"etaMins":18,"fee":29}` for free-metro, Priority for Pro, Standard otherwise)
   - `loyalty_upsell_bar` and `surge_fee_banner`, on for `free_metro_users`, with `vip_beta` and `pro_members` overrides at **higher segment priority** that turn them off
   - an Experimentation warehouse connection to Flagsmith's own Postgres, an `order_placed` metric, and the **running experiment** "Checkout flow A/B/C"
3. The environment key and admin token land in the `seed` volume (`/seed/flagsmith.json`, `/seed/admin-token`); Crave, the runner and the CLI read them from there.

## What you'll see

- **Crave** (food delivery, server-rendered): 18 combinations → 9 tiles + a 390×844 mobile tile. `Free Metro · Express Sheet` fails on desktop and mobile: *"Loyalty upsell bar covers Place Order button."*
- **Experiment integrity**: because `checkout_flow` is in a running Flagsmith experiment, FlagMatrix also warns: *"Checkout flow A/B/C is unreliable: express_sheet (40% of traffic) is broken for Free Metro users, so order_placed will under-count that variant."* A broken variant silently loses the experiment.
- **Pulse** (SaaS billing, flags evaluated only in the browser): 9 tiles, `Enterprise · Trial · Compact` fails: *"Upgrade is disabled."* Pulse contains no FlagMatrix code at all — the runner reroutes its Flagsmith calls to the shim.
- **Live re-run**: a Flagsmith environment webhook (registered by the seeder) tells the Studio when a flag or segment override changes; the grid re-runs about 5 s later. Segment *rule* edits don't fire Flagsmith webhooks, so press Run after those.
- **Experiment-Safe badge**: event batches blocked by the shim, plus Flagsmith's own count of stored preview identities and experiment events (both 0).

## How it works

```
             ┌──────────── Studio :4000 (grid, live over WebSocket)
             │
runner :4002 ── PUT plan ──▶ Safe Shim :4001 ──▶ Flagsmith :8000
  │  one isolated Playwright context per tile          ▲
  │  cookie fm_slot=slot_N ──▶ Crave :3000 ─ SSR SDK ──┘ identity fm:slot_N:<user>
  └─ browser SDK calls to Flagsmith are rerouted to the shim (+ x-flagmatrix-slot)
```

- **A tile = a persona + forced flags.** The persona's traits go to Flagsmith on a *transient* identity, so real segment rules and priorities decide segment-driven flags (that is where the demo bug comes from). Flag dimensions are forced by the shim, which also strips `metadata.experiment` so a forced variant never counts as an exposure.
- **Crave uses the official SDKs.** Server rendering uses `flagsmith-nodejs` (remote evaluation, `defaultFlagHandler` fallback) pointed at the shim; the browser uses `@flagsmith/flagsmith` with Experimentation events on (`getExperimentFlag('checkout_flow')` for the exposure, `trackEvent('order_placed')` for the metric). Ordinary visitors pass straight through to Flagsmith.
- **Quarantine, then proof.** In preview tiles the shim forces transient identities, blocks event/analytics batches and blocks writes. After each run the runner asks Flagsmith's admin API how many `fm:` identities exist and how many experiment events arrived during the run. The "0 QA writes" badge is that verification, not just the shim's own count.
- **Fail closed.** A request naming a slot that is not in the active plan gets `409` and never reaches Flagsmith.
- **Smart Matrix.** Up to `exhaustiveMax` (default 6) combinations are all rendered; above that a deterministic pairwise plan covers every 2-way pair plus the all-control baseline (Crave: 18 combinations → 9 tiles + 1 mobile tile).
- **Apps with browser-only flags need zero changes.** The runner reroutes the app's own Flagsmith API calls to the shim with the slot header (Pulse proves this). Only server-side evaluation needs the `fm:<slot>:<user>` identity.
- **Plain-English failures.** Steps target `data-testid`s. When a click is intercepted, the runner names the covering element from its `aria-label`, `data-fm-label` or test id.

The full protocol is in [`packages/contracts/CONTRACTS.md`](packages/contracts/CONTRACTS.md).

## Use it on your own app

Generate a matrix straight from your Flagsmith project — flags with running experiments become forced dimensions, and every segment becomes a persona whose traits satisfy its rules:

```sh
npm run build
node packages/cli/dist/index.js init \
  --flagsmith-api http://localhost:8000/api/v1 --token <admin token> \
  --environment <client env key> --app-url http://localhost:3000 \
  --flows-from packages/contracts/examples/crave.matrix.json --out matrix.json
```

Add `--feature <name>` to force more flags. Then:

1. Point your app's Flagsmith SDKs at the shim for server-side evaluation (`FLAGSMITH_API_URL=http://<shim>:4001/api/v1/`), and encode the `fm_slot` cookie into the identity: `fm:<slot>:<userId>`. Use remote evaluation and no caching for those requests.
2. Give interactive elements stable `data-testid`s, and anything that can overlap content an `aria-label` or `data-fm-label`.
3. Review or write the `matrix.json` (example: [`packages/contracts/examples/crave.matrix.json`](packages/contracts/examples/crave.matrix.json)): one `persona` dimension with traits, any number of `flag` dimensions, optional extra tiles (e.g. a 390×844 mobile tile), and flows.
4. Run the Studio, or `flagmatrix check --url <app> --matrix matrix.json --shim-url <shim>`.

## CI gate

[`.github/workflows/flagmatrix.yml`](.github/workflows/flagmatrix.yml) boots the compose stack, runs the check profile and uploads the HTML report. With the demo matrix it fails on purpose, proving the gate catches the Free Metro + Express Sheet bug. Swap in your own matrix to use it as a merge gate.

## Local development

Node.js 22+.

```sh
npm install
npm run build
npm test
npm run typecheck
```

| Package | Role |
| :--- | :--- |
| `packages/contracts` | zod schemas and protocol constants shared by everything |
| `packages/shim` | Safe Shim proxy: slot routing, transient identities, overrides, event quarantine |
| `packages/runner` | Planner (exhaustive / pairwise), Playwright engine, verification, HTTP + WebSocket API |
| `packages/studio` | Studio UI and proxy to the runner |
| `packages/cli` | `flagmatrix init` / `plan` / `check` + static HTML report |
| `apps/crave` | Demo food-delivery app (server + browser SDK) |
| `apps/pulse` | Demo SaaS billing app (browser SDK only, no FlagMatrix code) |
| `infra/` | Seeder, Caddyfile |

## Known limitations

- Remote evaluation only; `enableLocalEvaluation` is out of scope.
- Flagsmith still forwards `identify` calls to connected third-party integrations (Mixpanel, Segment, …) even for transient identities.
- The experiment-events delta counts every event in the run window, so real traffic during a run shows up as a false alarm (never a false pass).
- The CLI is a workspace package, not yet published to npm.
- Segment rule edits and override priority changes don't trigger Flagsmith webhooks, so they need a manual re-run.
- Self-hosted Flagsmith blocks webhooks to private addresses; compose allow-lists the Studio's internal alias via `SSRF_ALLOWED_HOSTS`.
- The compose file uses demo secrets. Set `DJANGO_SECRET_KEY`, `WAREHOUSE_CREDENTIALS_SECRET`, `FLAGMATRIX_ADMIN_PASSWORD` and the Postgres password before exposing it anywhere.

## Optional HTTPS deployment

Point DNS for your domain plus `crave.<domain>`, `pulse.<domain>` and `flagsmith.<domain>` at the host, copy `.env.example` to `.env`, set `SITE_DOMAIN`, `FLAGSMITH_DOMAIN`, `CRAVE_PUBLIC_URL`, `PULSE_PUBLIC_URL` and `FLAGSMITH_PUBLIC_URL`, open TCP 80/443, then `docker compose --profile tls up -d --build`. Caddy fetches certificates automatically.

## AI tool disclosure

This project was built by two developers with AI coding assistants (Claude Code, OpenAI Codex) used for implementation and review under the developers' direction.
