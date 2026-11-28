# FlagMatrix — See Every Version of Your App Before You Ship

**Event:** [Toggle Wars: The Flagsmith Experimentation Hackathon](https://www.wemakedevs.org/hackathons/flagsmith)  
**Track:** Track 03 — Build on Open Source Flagsmith  
**Team:** 2 Developers (+ AI Coding Subagents)  
**Build Window:** Thu Nov 26 (8:00 AM IST) – Sun Nov 29 (8:00 PM IST), 2026

---

## 1. The Short Version (10-Second Pitch)

**See every feature-flag and user-type combination of your app side by side, live — without breaking staging or messing up your experiment data.**

When you use [Flagsmith](https://github.com/Flagsmith/flagsmith) to roll out features and run A/B tests, your app stops being one website and becomes 10, 20, or 36 different versions depending on which flags are on and which user segment someone belongs to. **FlagMatrix** opens those versions side by side in one grid, clicks through your checkout flow across all of them at once, points out the exact combination that breaks in plain English, and runs the same check automatically in CI before you merge a pull request.

### Self-Hosting Saves You From SaaS Flag Bills — FlagMatrix Saves You From the Hidden QA Bill

Teams self-host open-source Flagsmith to cut SaaS costs and own their data. Those same lean teams cannot afford dedicated QA/UAT staff or multiple staging environments to manually test dozens of flag/segment combinations before every release.

- **Lower Cost:** Replaces repetitive manual UAT and extra staging overhead with a single Docker sidecar and `npx flagmatrix check` at zero extra licensing cost.
- **Faster Releases (Time):** Eliminates manual flag/account switching and `localStorage` resets with 1-click side-by-side verification and automated PR gates.
- **Fewer Bugs & Clean Experiment Data:** Catches segment-driven UI collisions before merge while keeping live Flagsmith Experimentation metrics 100% unpolluted by QA clicks.

---

## 2. The Real-World Story (Crave Demo App)

**Crave** is a polished, production-grade food-delivery web app (built with Next.js SSR and responsive desktop + mobile layouts, tested on mobile via a `390×844` Playwright viewport tile). It integrates Flagsmith's core capabilities:

- **3-Way A/B/C Experiment (`checkout_flow`):** Tests `classic` checkout (40%), `express_sheet` bottom drawer (40%), and `split_pay` (20%), measuring conversions via an `order_placed` metric backed by Flagsmith's local Postgres Experimentation warehouse.
- **Server-Side JSON Remote Config (`delivery_eta_mode`):** Backend reads structured JSON from Flagsmith (`{"etaMins": 18, "fee": 29, "label": "Express"}` vs. `{"etaMins": 38, "fee": 0, "label": "Standard"}`) to compute delivery fee and ETA on the server.
- **Real User Segments with Priority Rules:**
  - `free_metro_users` (`plan == "free" AND city_tier == "metro"`) enables a sticky **Loyalty Upsell Bar** (`loyalty_upsell_bar`) and a **Surge Banner** (`surge_fee_banner`).
  - `vip_beta` (`beta_opt_in == true`) has higher segment priority, hiding the upsell bar even for free-metro users.
  - `pro_members` (`plan == "pro"`) receives free delivery and no upsell bar.
- **Defensive Fallback (`default_flag_handler`):** Configured in SDK initialization so Crave degrades gracefully if the Flagsmith API is unreachable.

### The Bug FlagMatrix Catches in One Click
The team builds the `express_sheet` drawer while testing on Pro or VIP accounts. They forget that `free_metro_users` get a sticky Loyalty Upsell Bar pinned to the bottom of the screen. In production, Free Metro users on Express Sheet cannot click **"Place Order"** because the upsell bar sits directly over the button—while every other combination works cleanly.

Clicking **Run Checkout Across All** in FlagMatrix runs all tiles at once: three tiles confirm the order; `Free Metro · Express Sheet` turns red with an automatic plain-English caption:

> **"Loyalty upsell bar covers Place Order button."**

---

## 3. Architecture & Technical Specifications

### A. Isolated Playwright Contexts (No Fragile Iframes)
- **Why not iframes:** Websites block framing (`X-Frame-Options` / CSP) and same-origin iframes share `localStorage`. Flagsmith's JS SDK caches flags in `localStorage` under `FLAGSMITH_DB_<envKey>`, causing tiles to overwrite each other.
- **Solution:** One isolated Playwright `BrowserContext` per tile (dedicated `localStorage`, cookies, service workers disabled).
- **Smart Action Replay:** Replays actions by stable selectors (`data-testid` → `#id` → generated selector), not fragile X/Y coordinates. Playwright's built-in actionability checks automatically detect missing, disabled, or visually intercepted buttons and convert them into plain-English failure captions.
- **Unified Engine:** The exact same Playwright runner powers both the live Matrix Studio UI and the `npx flagmatrix check` CLI.

### B. Source-Verified Experiment & Identity Quarantine (Safe Shim)
Displays a live green proof badge: **`Experiment-Safe: N event batches blocked · 0 QA writes`**.
1. **Strips experiment metadata before exposure:** Flagsmith SDKs' `getExperimentFlag()` only queues an exposure when the response contains `metadata.experiment.in_experiment`. The Safe Shim strips that field from overridden flags.
2. **Blocks outbound analytics & event endpoints:** Intercepts and drops requests ending in `/v1/events` (covering both local `/api/v1/events/` and Flagsmith Cloud's `events.api.flagsmith.com/v1/events`) plus `/analytics/flags/` (v1 and v2), incrementing the live blocked-batch counter.
3. **Native transient identities:** Forces `GET /identities/?transient=true` and `POST /identities/` with `"transient": true` using synthetic IDs (`fm:<slot>:<uuid>`), ensuring zero junk QA identities are saved and zero real user traits leak in.
4. **Documented limitation:** Flagsmith still forwards `identify` calls to connected third-party integrations (e.g., Mixpanel, Segment) even for transient identities.

### C. Simultaneous Server-Side Flags (SSR, Node, Python, Go, Java)
- Point backend remote-evaluation `FLAGSMITH_API_URL` to the Safe Shim (`http://flagmatrix:4000/api/v1`).
- Encode the preview slot directly into the identity string: `fm:<slot>:<user_id>` (e.g., `fm:slot_3:user42`).
- **Why slot-in-ID beats custom headers:** Python's SDK lacks a per-request header hook, and Node's SDK fixes headers at initialization and can hit cache collisions when two slots share an identifier.
- **Guardrails:** Set `cache: 'no-store'` on preview requests in Next.js SSR. `enableLocalEvaluation` is explicitly out of scope for v1.

### D. Auto-Sizing Dynamic Grid & Smart Matrix
- **Not hardcoded to 2×2:** FlagMatrix reads active flags, multivariate variations, and segments directly from Flagsmith.
  - **Small space (≤ 6 combinations):** Renders every combination automatically (e.g., Crave's default 2 segments × 2 variants = 4 tiles in a 2×2 grid).
  - **Large space (> 6 combinations):** Activates **Smart Matrix** deterministic pairwise reduction (e.g., compressing 36 combinations → 9 tiles covering all 2-way pairs, always preserving an all-control baseline).
- **Responsive Layout & Worker Pool:**
  - CSS grid auto-adapts: `2 columns` (2–4 tiles), `3 columns` (5–9 tiles), scrollable grid (10+ tiles).
  - Under the hood, Playwright runs a **max-4 concurrency worker pool** behind a **single-flight queue guard**, preventing memory spikes or OOM crashes when multiple judges click simultaneously.

### E. Turnkey Docker Compose, Auto-Seeder & Dual CLI Distribution
- **Auto-Seeder on `docker compose up`:** Boots self-hosted Flagsmith with `EXPERIMENTATION_ENABLED: 'true'` and `USE_POSTGRES_FOR_ANALYTICS: 'true'`. The seeder script checks `GET /api/v1/auth/users/`, bootstraps the superuser, creates the org/project/environments, connects the local Postgres experimentation warehouse via:
  ```http
  POST /api/v1/environments/<env_key>/warehouse-connections/
  { "warehouse_type": "postgres", "config": { "source": "flagsmith_database" } }
  ```
  and seeds Crave's flags, segments, and `checkout_flow` experiment with zero manual key copying.
- **Dual Distribution:**
  - **Compose Profile (`flagmatrix-check`):** `docker compose --profile check run --rm flagmatrix-check` reuses the Playwright Docker image so judges never hit local browser/OS library issues.
  - **Standalone CLI (`npx`):** `npx flagmatrix check --url <target>` works against either `http://localhost:4000` or the live AWS URL for real-world Track 03 adoption and GitHub Actions CI gating.

---

## 4. Scorecard Alignment (Toggle Wars Track 03)

| Judging Criterion | FlagMatrix Implementation & Alignment |
| :--- | :--- |
| **Use of Flagsmith (25%)** | Driven directly by 3-way multivariate flags, JSON remote config, compound segments, segment priority, transient identities, and Experimentation event quarantine. Remove Flagsmith and the product disappears. |
| **Impact & Scope (25%)** | Solves a real engineering & cost pain point for self-hosted OSS teams—catching broken flag/segment combos before merge without extra staging environments or polluted experiment metrics. |
| **Creativity (25%)** | Turns invisible flag combinations into a visual studio with selector-based action replay, plain-English obstruction captions, simultaneous SSR rendering, and Smart Matrix pairwise compression. |
| **Demo Video (25%)** | Opens straight on the live Crave grid; 1 click catches a segment-driven checkout bug in 30 seconds, followed by SSR pricing proof, live 0-QA-events proof in Flagsmith, and a failing CLI check. |
| **Track 03 Reusability & Deployment** | Zero-setup `docker compose up`, live AWS EC2 sandbox, standalone `npx flagmatrix check`, Playwright fixture, 1-file GitHub Actions workflow, and a zero-assumption README. |

---

## 5. AWS Hosting, Two IAM Users & Cost Guardrails

### Step 0A — $25 AWS Budget Guardrail
- In **AWS Billing → Budgets → Create budget → Cost budget**, set **$25/month** on your $180 credit account.
- Configure email alerts at **50% ($12.50)** and **80% ($20.00)**.
- **Verify:** Budget status displays **Active**.

### Step 0B — Two Scoped IAM Users (No Root Sharing)
- Create an IAM Group named `flagmatrix-devs` with `AmazonEC2FullAccess`, `AmazonSSMFullAccess`, and `CloudWatchLogsFullAccess` (keeping billing and IAM admin restricted to the root/admin account).
- Create two individual users (`dev1-saad` and `dev2-teammate`), add both to `flagmatrix-devs`, enforce **MFA**, and configure separate local CLI profiles (`aws configure --profile flagmatrix`).
- **Verify:** Both developers run `aws sts get-caller-identity --profile flagmatrix` and see their own IAM ARN.

### Step 0C — Single-EC2 Deployment Architecture
- **Instance:** Single `t3.large` (2 vCPU, 8 GB RAM, 30 GB gp3 EBS) in `ap-south-1` (Mumbai).
- **Estimated Cost:** ~$0.0896/hr (~$2.15/day) → **~$15 total for 7 days** (plus ~$2 EBS). Terminate after judging concludes.
- **HTTPS:** Containerized **Caddy** sidecar in `docker-compose.yml` for automatic Let's Encrypt TLS (no ALB/ACM overhead).
- **Stability:** Max-4 Playwright worker pool + single-flight queue guard protects the 8 GB instance from concurrent judge clicks.

---

## 6. Demo Storyboard (2 min 30 sec)

1. **0:00 – 0:20 | Open on the Live Grid + OSS Cost Pitch:** Start immediately on the Crave grid (no intro slides). Deliver the 2-sentence pitch: self-hosting Flagsmith cuts SaaS flag bills; FlagMatrix cuts the hidden QA/UAT bill. Show the live `free_metro_users` and `vip_beta` segment rules in self-hosted Flagsmith.
2. **0:20 – 1:10 | One Click Catches the Bug + Clean Experiment Proof:** Click **Run Checkout Across All**. Three tiles confirm orders; `Free Metro · Express Sheet` turns red (*"Loyalty upsell bar covers Place Order button"*). Highlight the green **"Experiment-Safe: N event batches blocked · 0 QA writes"** badge and briefly show the live Flagsmith Experimentation dashboard with **0 QA exposures/conversions**.
3. **1:10 – 1:45 | SSR JSON Config + Mobile Viewport + Smart Matrix:** Show `delivery_eta_mode` JSON config rendering distinct server-side ETA/fees simultaneously, highlight the `390×844` mobile viewport tile, and toggle **Smart Matrix** to show auto-sizing (36 combos → 9 tiles).
4. **1:45 – 2:30 | Reusability, CLI Gate & Turnkey Compose:** Show `matrix.json` (proving it works with any app, not just Crave), run `npx flagmatrix check` (exits `1` with the failure caption + static HTML report), flash the 1-file GitHub Actions YAML, and close on `docker compose up` + README.

---

## 7. Detailed 2-Developer + AI Subagent Execution Plan

### Monorepo Boundaries (Zero Merge Conflicts Across Subagents)
- `/packages/contracts` — Shared TypeScript schemas (`matrix.json`, `slot-result.json`) — **lock in Phase 0**.
- `/apps/crave` — Dev 1 (+ UI subagents).
- `/packages/studio` — Dev 1 (+ UI subagents).
- `/packages/shim` — Dev 2 (+ backend/infra subagents).
- `/packages/runner` & `/packages/cli` — Dev 2 (+ backend/infra subagents).
- `/infra` — `docker-compose.yml`, `seeder/`, `Caddyfile`, GitHub Actions YAML.

### Phased Schedule (Thu Nov 26, 10:30 PM IST – Sun Nov 29, 8:00 PM IST)

| Phase & Window | Dev 1 (UI, Crave App, Studio & Video) | Dev 2 (Engine, Shim, Auto-Seeder, AWS & CLI) |
| :--- | :--- | :--- |
| **Phase 0: Setup & Contracts**<br>*Thu Nov 26, 10:30 PM – 12:30 AM IST* | Init monorepo (`/apps/crave`, `/packages/studio`, `/packages/contracts`). Lock TypeScript types for `matrix.json` and `slot-result.json` before spawning subagents. | Set $25 AWS Budget alert, create `flagmatrix-devs` group + 2 IAM users (`dev1-saad`, `dev2-teammate`). Boot base Flagsmith Compose with `EXPERIMENTATION_ENABLED: 'true'` and verify `200` at `/health/liveness/`. |
| **Phase 1: Core Vertical Slice**<br>*Fri Nov 27, 9:00 AM – 4:00 PM IST* | Build high-polish **Crave** Next.js SSR app: menu, cart, Classic / Express Sheet / Split Pay checkouts, SSR `delivery_eta_mode` ETA/fee, `default_flag_handler`, and sticky Loyalty Upsell Bar collision for `free_metro_users`. | Build Flagsmith **auto-seeder** (superuser, org/project/env, Postgres warehouse connection, flags/segments/experiment). Build **Safe Shim proxy** (`fm:<slot>:<uuid>`, `transient=true`, `in_experiment` stripping, `/v1/events` & `/analytics/flags/` quarantine + live counter). |
| **Phase 2: Engine & Studio**<br>*Fri Nov 27, 4:00 PM – Sat Nov 28, 1:00 PM IST* | Build **Matrix Studio UI**: dynamic auto-sizing grid (2 cols for 2–4 tiles, 3 cols for 5–9), 2×2 vs. Smart Matrix toggle, `390×844` mobile viewport tile, live Experiment-Safe badge, and plain-English failure cards. | Build **Playwright runner**: isolated `BrowserContext` per tile, max-4 worker pool, single-flight queue guard, selector-based action replay, obstruction/5xx/console assertions, and deterministic **Smart Matrix** pairwise generator (`flagmatrix plan`). |
| **Phase 3: CLI, AWS & CI Gate**<br>*Sat Nov 28, 1:00 PM – 10:00 PM IST* | Polish UI responsiveness, verify desktop + mobile viewports, and test live EC2 deployment end-to-end. | Ship `npx flagmatrix check` (non-zero exit + static HTML report), Compose `check` profile, Playwright fixture, and 1-file GitHub Actions YAML. Provision `t3.large` EC2 in Mumbai with Caddy auto-HTTPS and run all 3 acceptance checks. |
| **Phase 4: Video & Submit**<br>*Sun Nov 29, 9:00 AM – 8:00 PM IST* | Record and edit the 2.5-minute demo video (live grid, 1-click bug catch, 0 QA events in Flagsmith dashboard, SSR ETA, CLI failure). | Finalize zero-assumption README (including AI tool disclosure), verify zero secrets in Git, star the Flagsmith repo, and submit to **Track 03** before 8:00 PM IST. |

---

## 8. Explicit Cut List (Scope Protection)

- **No** separate Expo / React Native Web app (use a `390×844` Playwright mobile viewport tile of Crave instead).
- **No** pixel-by-pixel visual diffing between variants (variants are intentionally different; Playwright actionability assertions + plain-English captions catch real bugs cleanly).
- **No** live proxying of arbitrary third-party websites (scope live studio to local/Docker apps).
- **No** arbitrary mouse/keystroke/scroll mirroring across cross-origin iframes (use selector-based action replay).
- **No** hosted shareable report links or full GitHub Marketplace Action (ship a static HTML report artifact + 1-file workflow YAML).
- **No** `enableLocalEvaluation` support in v1 (remote evaluation only).

---

## 9. Three Mandatory Acceptance Checks

1. **Simultaneous Server-Side Isolation:** Send Free Metro and Pro requests concurrently to the same running Crave backend—verify both receive distinct server-rendered ETA/fees while a normal request with no slot receives the Flagsmith default.
2. **Verified Zero-Pollution Quarantine:** Flush the Flagsmith SDK during a matrix run—verify FlagMatrix logs `N > 0` blocked event batches while self-hosted Flagsmith receives `0` new experiment events and `0` saved QA identities.
3. **Zero-Setup Boot:** Clone the repo fresh, run `docker compose up`, and confirm Flagsmith auto-seeds itself (including Postgres Experimentation) and the working grid loads at `http://localhost:4000` with zero manual key copying.