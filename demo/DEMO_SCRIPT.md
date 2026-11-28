# Demo script (2 min 30 s)

For the Toggle Wars video. One take, screen at 1440×900, browser zoom 100 %. Times are cumulative.

## Before recording

```bash
cd demo
docker compose up --build -d          # wait until http://localhost:4000 shows "Crave"
docker compose --profile check run --rm check   # warms everything up and leaves one run in history
```

Open four tabs: **Studio** `localhost:4000`, **Crave** `localhost:3000`, **Flagsmith** `localhost:8000`
(logged in as `admin@flagmatrix.local` / `flagmatrix-demo`, on Crave → Development → Features),
and a terminal in `demo/`. Studio tab on the Crave app home.

---

## 0:00 – 0:20 · The problem

**Show:** Crave tab. Add the burger, open checkout. Switch "Viewing as" to *Free · Metro*, then *Pro*.

**Say:** "This is Crave, a food-delivery app on self-hosted Flagsmith. Checkout is an A/B/C
experiment, prices come from a Java service reading JSON remote config, and segments with priorities
decide who sees what. So Crave isn't one app — it's every flag variant times every segment. Nobody
clicks through all of them before a release."

## 0:20 – 0:45 · One service in your compose

**Show:** `demo/docker-compose.yml`, scroll to the `flagmatrix:` block (about 15 lines), then
`demo/flagmatrix.yml`.

**Say:** "FlagMatrix is one service you add next to Flagsmith: an admin token, a port for the Studio,
a port for the Safe Shim. The config names the app, the Flagsmith project and environment, and the
flow — add to cart, checkout, place order. Everything else comes from Flagsmith."

## 0:45 – 1:05 · What will be tested, in plain English

**Show:** Studio app home. Scroll slowly: Flow → Versions → Flags and variants (Checkout flow, In
experiment, 40/40/20) → Who is tested (segment descriptions and rules) → Experiments.

**Say:** "FlagMatrix read the real flags, segments and the running experiment. Thirteen versions:
every kind of visitor times every checkout, plus the riskiest one on a phone. No slot ids, no JSON —
'Free-plan customers in metro cities', 'Express sheet checkout'."

## 1:05 – 1:40 · Run it

**Show:** Click **Run 13 versions**. Tiles fill in live. Three go red. Click the red
*Free-plan customers in metro cities · Express sheet checkout* tile.

**Say:** "Each version runs in its own isolated browser. Three fail. Here's why, in one sentence:
the loyalty upsell bar covers the Place order button — and it's outlined on the screenshot. Pro
members on Split Pay can't order either: that one is a backend bug in the Java pricing service,
caught through the same shim."

## 1:40 – 2:05 · Why it matters for the experiment, and why the data is clean

**Show:** Close the drawer. Point at "What this means for your experiments", then the green
**No test data reached your experiment** badge.

**Say:** "Both broken versions are live experiment variants — 40 % and 20 % of traffic — so
order_placed will under-count them and the A/B/C result can't be trusted. And none of our test
traffic polluted it: the shim forced transient identities, stripped experiment metadata and blocked
event batches, and Flagsmith itself confirms zero test users and zero experiment events."

## 2:05 – 2:20 · Live re-run

**Show:** Flagsmith tab → `surge_fee_banner` → toggle it on → back to the Studio; the run starts by
itself within ~5 s.

**Say:** "Change a flag in Flagsmith and FlagMatrix re-runs on its own, through a webhook."

## 2:20 – 2:30 · CI

**Show:** Terminal: `docker compose --profile check run --rm check` output (3 FAIL lines, exit 1),
or the green GitHub Actions run of the demo job.

**Say:** "Same engine in CI: `flagmatrix check` exits 1 until the bugs are fixed. FlagMatrix —
see every version of your app before your users do."

---

**After recording:** toggle `surge_fee_banner` back off in Flagsmith.

**If something goes wrong:** `docker compose logs flagmatrix`; the Studio's left rail shows whether
Flagsmith and the shim are connected. A run takes about 30–60 s on a laptop.
