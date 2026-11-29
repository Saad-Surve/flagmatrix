# Demo script

About three minutes, in four acts: **the app → the flags behind it → the problem → FlagMatrix** (first for product people, then for engineers). Screen at 1440 × 900, browser zoom 100 %.

| | Local | Hosted |
| :--- | :--- | :--- |
| Crave | http://localhost:3000 | https://crave.flagmatrix.duckdns.org |
| Flagsmith | http://localhost:8000 | https://flagsmith.flagmatrix.duckdns.org |
| FlagMatrix Studio | http://localhost:4000 | https://flagmatrix.duckdns.org |

Flagsmith login: `admin@flagmatrix.local`, password `flagmatrix-demo` locally (hosted: see `FLAGSMITH_ADMIN_PASSWORD` in the server's `.env`). Studio password (hosted only): none while the hackathon is judged (`FLAGMATRIX_STUDIO_TOKEN` is empty in the server's `.env`; the previous value is in `.env.with-studio-token.bak`). Otherwise `FLAGMATRIX_STUDIO_TOKEN`, any user name.

## Before recording

```bash
cd crave
docker compose up --build -d
docker compose --profile check run --rm check     # warms everything up; leaves one run in the Studio history
```

Open five tabs, in this order: **Crave** (as Free · Metro), **Flagsmith** (logged in, Crave → Development → Features), **Studio** (Crave app page), the **compose file** in your editor (`crave/docker-compose.yml`, scrolled to `flagmatrix:`), and a **terminal** in `crave/`.

---

## Act 1 — Crave, an app that's really many apps (0:00 – 0:40)

**Show:** Crave as *Free · Metro*. Point at the strip under the headline: *18 min · Express*, *₹19 surge active*, *Checkout test: Classic review*. Switch **Viewing as** to *Pro*: free delivery, 10 % off, no surge, no Pro bar. Switch to *VIP beta*.

**Say:** "This is Crave, a food-delivery app. Watch what happens when I switch who I am: delivery time, fees, surge pricing, discounts, even the checkout itself change. None of that is in the code as if-statements per customer — it all comes live from our self-hosted Flagsmith."

**Show:** Click **Behind the scenes**. Scroll the drawer slowly: the visitor's traits, *vip_beta (priority win)*, then each flag with its plain-English reason ("Assigned to Variant C of the Checkout flow A/B/C experiment", "Off — suppressed by vip_beta segment override").

**Say:** "Here's what's going on under the hood: who Flagsmith thinks I am, which segment won, and why every flag on this page has the value it has — some evaluated in the browser, some in our Node server, some in a Java pricing service."

## Act 2 — The flags in Flagsmith (0:40 – 1:10)

**Show:** Flagsmith tab → **Segments**: `free_metro_users`, `vip_beta`, `pro_members` and their rules. → **Features**: `checkout_flow` (multivariate 40/40/20), `delivery_eta_mode` and `member_discount` (JSON remote config), `loyalty_upsell_bar`, `surge_fee_banner`, each with segment overrides. → **Experiments**: *Checkout flow A/B/C*, running, metric `order_placed`.

**Say:** "Three segments with priorities, six flags, JSON remote config read by two different backends, and a live A/B/C experiment that randomly assigns every visitor one of three checkouts.
So how many versions of Crave exist right now? Every kind of customer, times every checkout, times every config — and the experiment decides at random who gets which. Nobody clicks through all of those before a release. And if you try it with test accounts, your clicks land in the experiment's data."

## Act 3 — FlagMatrix, for anyone on the team (1:10 – 2:15)

**Show:** Studio → **Crave**. Scroll: *Flow* (Open the home page → Add to cart → Checkout → Place order → Order confirmed), *Versions* (12 combinations + 1 on a phone), *Flags and variants* (Checkout flow · In experiment · 40/40/20), *Who is tested* (segments in plain English).

**Say:** "FlagMatrix read all of that straight from Flagsmith. It turns it into the versions that matter — every kind of customer times every checkout, plus the riskiest one on a phone — and describes them in words a product manager can read."

**Show:** Click **Run 13 versions**. Tiles fill in live; three turn red. Click *Free-plan customers in metro cities · Express sheet checkout*.

**Say:** "Each version runs in its own real browser. Three are broken. This one, in one sentence: the Pro upsell bar covers the Place order button — outlined right there. Free metro customers on the express checkout literally can't order. Pro members on Split Pay can't either — that one is a backend bug in the Java pricing service, caught through the same run."

**Show:** Close the drawer. Point at **What this means for your experiments**, then the green **No test data reached your experiment** badge.

**Say:** "And it tells you what that means for the business: both broken checkouts are live experiment variants — 40 % and 20 % of traffic — so the A/B/C result can't be trusted. Meanwhile none of these test runs touched the experiment: Flagsmith itself confirms zero test users and zero events stored."

**Show (optional, 10 s):** Flagsmith tab → toggle `surge_fee_banner` → Studio starts a new run by itself.

**Say:** "Change a flag in Flagsmith, and FlagMatrix re-runs on its own."

## Act 4 — For engineers (2:15 – 3:00)

**Show:** `crave/docker-compose.yml`, the `flagmatrix:` service (one image, an admin token, two ports). Then `crave/flagmatrix.yml` (the app URL, the Flagsmith project, the flow).

**Say:** "Adding it to a self-hosted Flagsmith is one service in your compose file: the `flagmatrix` image from Docker Hub, an admin token, a port for the Studio and one for the Safe Shim — a small Java proxy your SDKs point at during tests, which forces each version's flags and keeps test traffic out of your data."

**Show:** Terminal:
```bash
npx flagmatrix init --help
docker compose --profile check run --rm check ; echo "exit=$?"
```
Let the output scroll: *10 passed, 3 failed*, the two EXPERIMENT lines, *No test data reached your experiment*, `exit=1`.

**Say:** "The same engine is a CLI on npm. `init` generates the matrix from your Flagsmith project; `check` runs it in CI and exits 1 until the bugs are fixed — every pull request gets checked against every flag combination."

**Close on:** the Studio run page. "FlagMatrix: see every version of your app before your users do."
