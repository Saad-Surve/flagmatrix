# FlagMatrix demo: Crave

Crave is a food-delivery checkout (menu, cart, checkout, order confirmed) wired to a self-hosted
Flagsmith. It is the demo suite for [FlagMatrix](../flagmatrix): the product is built from
`../flagmatrix` and configured only through environment variables and [`flagmatrix.yml`](flagmatrix.yml),
exactly like a founder adding one service to their own compose file. Nothing in this directory
imports product source.

## Why one app, and why a Java pricing service

The demo used to ship two apps (Crave and Pulse). Pulse is gone: one product that exercises all
three flag paths is a better story than two shallow ones, and Crave's browser SDK already proves the
zero-change browser path that Pulse showed.

Crave has three ways of reading flags, and FlagMatrix has to keep all three honest:

1. **Browser SDK** (`@flagsmith/flagsmith`) in `crave-web`. Records the `checkout_flow` experiment
   exposure and the `order_placed` metric. Talks to Flagsmith directly; FlagMatrix reroutes it
   inside preview tiles. Zero FlagMatrix code in the page.
2. **Node server SDK** (`flagsmith-nodejs`) in `crave-web`. Renders the checkout variant, the loyalty
   bar and the surge banner on the server. Points at the Safe Shim and uses the identity
   `fm:<slot>:<user>` when the `fm_slot` cookie is present.
3. **Java server SDK** (`flagsmith-java-client` 7.4.3) in `crave-pricing`. Prices the cart
   (delivery fee, surge, member discount, Split Pay schedule) from JSON remote configs. It receives
   the same forwarded identity from `crave-web`, so the shim is shown to be language-agnostic.

## Architecture

```
                   browser (real user, or a FlagMatrix tile)
                      |                          \
                      | HTML + /api/quote         \ Flagsmith JS SDK (exposure, order_placed)
                      v                            \  rerouted to the shim only inside tiles
              +--------------+                      \
              |  crave-web   |  Node 22, SSR         \
              |   :3000      |                        \
              +--------------+                         \
                 |        |  POST /quote                 \
  flagsmith-nodejs        |  {identity: fm:<slot>:<user>,  \
  (identity fm:<slot>:u)  |   cart, checkoutFlow}           \
                 |        v                                  \
                 |   +---------------+                        \
                 |   | crave-pricing |  Java 21               \
                 |   |    :8080      |                         \
                 |   +---------------+                          \
                 |        | flagsmith-java-client                \
                 v        v                                       v
              +--------------------------------+          +---------------+
              | FlagMatrix  Safe Shim  :4001   |--------->|   Flagsmith   |
              | (ordinary traffic passes thru) |          |     :8000     |
              +--------------------------------+          +---------------+
              | FlagMatrix  Studio     :4000   |  admin API + webhook  ^
              | Playwright tiles, report, CLI  |-----------------------+
              +--------------------------------+
```

## Flags and segments (seeded, idempotent)

| Segment | Rule |
| :--- | :--- |
| `vip_beta` | `beta_opt_in` is true |
| `pro_members` | `plan` is pro |
| `free_metro_users` | `plan` is free and `city_tier` is metro |

Segment override priority matters: the order above is the priority order for every flag that has
overrides. A beta tester on the free plan in a metro city matches `free_metro_users` too, but
`vip_beta` wins, so beta testers never see the upsell bar or surge pricing.

| Flag | Kind | Read by | Behaviour |
| :--- | :--- | :--- | :--- |
| `checkout_flow` | multivariate, running experiment "Checkout flow A/B/C" (classic 40 / express_sheet 40 / split_pay 20), metric `order_placed` | crave-web (Node + browser) | which checkout the customer sees |
| `delivery_eta_mode` | JSON remote config | crave-pricing (Java) | Standard 38 min free; Express 18 min ₹29 (free metro); Priority 26 min free (Pro); Beta Priority 22 min free (VIP beta) |
| `loyalty_upsell_bar` | boolean | crave-web | sticky Crave Pro upsell, on for free metro only |
| `surge_fee_banner` | boolean + JSON `{"surgeFee":19}` | crave-web and crave-pricing | banner in the app and the surge fee in the price, on for free metro only |
| `member_discount` | JSON remote config | crave-pricing | `{"discountPct":10}` for Pro members only |
| `split_pay_config` | JSON remote config | crave-pricing | `{"installments":3,"minOrderValue":240}` |

Every flag and segment has a description in Flagsmith; FlagMatrix shows them to product managers.

## The planted bugs (what only the matrix catches)

Everything passes except two cross-segment bugs. Neither shows up in any single-flag or
single-persona check.

**1. Free Metro x Express Sheet: the loyalty bar covers Place Order (UI).**
`loyalty_upsell_bar` is on for free metro users. The Express Sheet is a bottom sheet whose Place
order button sits in the bottom 74px of the screen, exactly where the sticky bar is pinned
(`z-index` above the sheet). The button is visible but unclickable, on desktop and on the 390x844
mobile tile. FlagMatrix reports it as "Loyalty upsell bar covers Place order button." VIP beta and
Pro users do not have the bar, so the same variant works for them. The checkout experiment is
affected for the 40% of free metro traffic in `express_sheet`, so `order_placed` under-counts.

**2. Pro x Split Pay: the pricing service cannot price the order (backend).**
`crave-pricing` checks the Split Pay minimum order value (`split_pay_config.minOrderValue`, ₹240)
against the subtotal after the Pro discount (₹249 - 10% = ₹225) instead of the cart value. For
everyone else the burger (₹249) qualifies. For Pro members the quote returns HTTP 422, `crave-web`
shows "Couldn't price Split Pay" and disables Place order. FlagMatrix reports "Place order is
disabled." The code is in `crave-pricing/src/main/java/dev/crave/pricing/PricingEngine.java`
(`splitPayOption`), and there is no unit test for the Pro x Split Pay combination, which is how it
shipped. The bug does not depend on forced flag values, so it reproduces in any generated tile with
persona Pro and `checkout_flow` = `split_pay`.

## Run it

```bash
cd demo
docker compose up --build
```

On a clean clone this starts Postgres, Flagsmith, the Flagsmith task processor, the admin-token
bootstrap, the seeder, `crave-web`, `crave-pricing`, FlagMatrix and a one-shot `webhook` step that
registers FlagMatrix's live re-run webhook in Flagsmith (through FlagMatrix's own API).
First start takes a few minutes (Flagsmith migrations, Maven and Docker builds).

| URL | What |
| :--- | :--- |
| http://localhost:4000 | FlagMatrix Studio |
| http://localhost:3000 | Crave (use the "Viewing as" switcher top right to become any user type) |
| http://localhost:8000 | Flagsmith. Login `admin@flagmatrix.local` / `flagmatrix-demo` |
| http://localhost:4001/__flagmatrix/health | FlagMatrix Safe Shim |

All ports are bound to 127.0.0.1. Open the Studio, pick the `crave` app and press Run: FlagMatrix
generates the versions from Flagsmith (4 kinds of visitor, one per segment plus "in no segment",
x 3 checkout variants = 12 versions, plus the riskiest one again on a 390x844 phone) and three of the
13 turn red: both planted bugs, and the upsell bug again on the phone. Change a flag or a segment
override in Flagsmith and the grid re-runs by itself a few seconds later (live re-run webhook).

A walkthrough for the video is in [`DEMO_SCRIPT.md`](DEMO_SCRIPT.md).

Useful commands:

```bash
# CI-style check; the report lands in demo/flagmatrix-report/. Exit code 1 while the planted bugs exist.
docker compose --profile check run --rm check

# Re-seed Flagsmith (idempotent, safe any time)
docker compose run --rm seeder

# Start over from nothing
docker compose down -v
```

Flagsmith comes from Docker Hub (`flagsmith/flagsmith:latest`); set `FLAGSMITH_IMAGE` to pin a
version or use another registry (e.g. `docker.flagsmith.com/flagsmith/flagsmith:latest`).

### Real phones and cloud browsers

The phone tile is a 390x844 touch viewport in the local Chromium. To run tiles on a remote browser
(a local `npx playwright run-server`, or a cloud device grid that exposes a Playwright endpoint), set
`FLAGMATRIX_BROWSER_WS_ENDPOINT` (and `FLAGMATRIX_BROWSER_CONNECT_HEADERS` for credentials) on the
`flagmatrix` service. The remote browser must be able to reach `crave-web` and the shim (cloud
providers need their tunnel). See [`../flagmatrix/docs/cloud-browsers.md`](../flagmatrix/docs/cloud-browsers.md).

To use a hand-written matrix instead of one generated from Flagsmith, uncomment the `matrix:` line
in `flagmatrix.yml`; the fallback lives in [`matrices/crave.matrix.json`](matrices/crave.matrix.json).

## Layout

```
demo/
  docker-compose.yml     Flagsmith + seed + Crave + the founder-style flagmatrix service
  flagmatrix.yml         the only FlagMatrix configuration: app, flags to force, checkout flow
  matrices/              hand-written fallback matrix
  seeder/                seed.mjs (Flagsmith org/project/segments/flags/experiment), admin_token.py
  crave-web/             Node 22 SSR storefront + checkout UI (public/ holds CSS and browser JS)
  crave-pricing/         Java 21 pricing service (Maven wrapper, JUnit 5 tests)
  docs/screenshots/      UI screenshots
```

Removed from the previous demo: the Caddy/TLS profile (the compose file is simpler without it) and
Pulse.

## How Crave follows the FlagMatrix app conventions

- Stable `data-testid`s in every checkout variant: `add-to-cart-0`, `open-checkout`, `place-order`,
  `order-confirmed`.
- `aria-label` / `data-fm-label` on anything that can cover content ("Loyalty upsell bar").
- Server-side flags use `fm:<slot>:<user>` identities when the `fm_slot` cookie is present, and the
  identity is forwarded to `crave-pricing`. Both server SDKs point at the shim and use remote
  evaluation. Responses are `no-store`.
