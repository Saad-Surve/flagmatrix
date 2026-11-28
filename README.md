# FlagMatrix

**See every version of your app before your users do.**

FlagMatrix tests every combination of your [Flagsmith](https://github.com/Flagsmith/flagsmith) feature flags, user segments and experiments in real browsers. It tells you in plain English which combination breaks, and it never pollutes your experiment data.

![FlagMatrix Studio](flagmatrix/docs/images/studio.png)

```
13 versions · 10 passed · 3 failed
FAIL  Free-plan customers in metro cities × Express sheet   Loyalty upsell bar covers Place order button.
FAIL  Crave Pro members × Split pay                         Place order is disabled.
No test data reached your experiment. Flagsmith confirms 0 test users and 0 events were stored.
```

## The problem

Once you use feature flags, you no longer ship one app. You ship one version for every combination of flag variant × user segment × running experiment.

Three segments and a three-way A/B/C test already make twelve different checkouts. Nobody clicks through all twelve before a release, so bugs hide in the combinations. Picture a Pro upsell bar that only free users see, covering a button that only appears in variant B. No single-flag test and no single test account will find it.

Testing with real accounts makes things worse. Your test clicks land in the experiment and skew the results you're about to make decisions on.

## What FlagMatrix does

1. **Reads your real setup.** It pulls flags, segments, priorities and running experiments from the Flagsmith admin API. You don't write a test matrix by hand.
2. **Builds the matrix.** Every kind of customer × every variant becomes one version. It can also add the riskiest version again on a phone (390×844), and it plans pairwise when the full grid is too big.
3. **Replays your key flow in every version at once.** For example "Add to cart → Checkout → Place order". Each version runs in its own isolated Playwright browser.
4. **Explains each failure in one sentence**, with a screenshot that outlines the culprit, written so a product manager can read it.
5. **Shows the business impact.** For example: "Express sheet is a live variant with 40% of traffic, so this A/B result can't be trusted."
6. **Keeps your data clean.** Test traffic goes through the **Safe Shim**, which:
   - evaluates segments for real on throwaway identities;
   - strips experiment metadata;
   - blocks analytics events.

   After each run, FlagMatrix asks Flagsmith to *prove* that nothing was stored.
7. **Re-runs on its own** whenever someone changes a flag in Flagsmith, through a webhook.

There are two ways to use it:

| | For | What you get |
| :--- | :--- | :--- |
| **Studio** (web UI, port 4000) | Product managers, QA, designers | Pick an app and press **Run**. You get a segment × variant grid of screenshots, plain-English failures, experiment impact and run history. |
| **CLI** (`flagmatrix` on npm) | Engineers, CI | `init` generates the matrix from Flagsmith, `plan` previews it, `check` runs it and exits non-zero on a bug or a data leak, and `doctor` checks the setup. |

## How it works

```
  Studio / CLI ──▶ FlagMatrix server :4000 ── Playwright, one isolated browser per version
                         │ reads flags, segments, experiments          │
                         ▼                                             ▼
                  Flagsmith admin API                            your app (browser + backend)
                         ▲                                             │ flag requests
                         │ "0 test identities, 0 events stored"        ▼
                         └─────────────────────────────── Safe Shim :4001 ──▶ Flagsmith
                                            forces each version's flags, stores nothing,
                                            passes normal traffic through untouched
```

- **Browser SDK apps need no code changes.** FlagMatrix reroutes the SDK's requests to the shim, but only inside its own test browsers.
- **Backends that read flags** (Node, Python, Java, Go and others) need two changes:
  - point the SDK at the shim;
  - use the identity `fm:<slot>:<user>` when a request carries the `fm_slot` cookie.

  That's about five lines; see [server-side SDKs](flagmatrix/docs/server-side-sdks.md).
- **The shim is safe in the path of real traffic.** Requests without a test slot go straight to Flagsmith.

## What you need

- **Self-hosted Flagsmith** that the FlagMatrix container can reach, for example `http://flagsmith:8000/api/v1` on the same compose network.
- **A Flagsmith admin token.** The best choice is an Organisation API key: Organisation settings → API Keys. A user auth token also works. Note that the client-side environment key is *not* enough, because FlagMatrix reads your project structure.
- **Your web app**, at a URL the container can reach (for example `http://shop:3000`). It should have stable `data-testid`s on the buttons in your key flow.
- **To run it:**
  - the Docker image needs Docker with Compose v2;
  - the CLI on its own needs Node 22+ and Playwright's Chromium.

## Use it with Docker (recommended)

One image, [`saadsurve1702/flagmatrix`](https://hub.docker.com/r/saadsurve1702/flagmatrix), built for amd64 and arm64. It holds the Studio, the runner, the Safe Shim and the CLI.

**1. Save the admin token** to a file, never to the compose file:

```bash
mkdir -p secrets && (umask 077; printf '%s' 'PASTE_TOKEN_HERE' > secrets/flagsmith_admin_token) && echo secrets/ >> .gitignore
```

**2. Add one service** to the compose file that runs your Flagsmith:

```yaml
services:
  flagmatrix:
    image: saadsurve1702/flagmatrix:latest
    environment:
      FLAGSMITH_API_URL: http://flagsmith:8000/api/v1            # Flagsmith, as this container sees it
      FLAGSMITH_ADMIN_TOKEN_FILE: /run/secrets/flagsmith_admin_token
      FLAGSMITH_BROWSER_API_URL: http://localhost:8000/api/v1    # Flagsmith, as your app's browser code sees it
      # FLAGMATRIX_STUDIO_TOKEN: change-me                       # password-protect the Studio
    secrets: [flagsmith_admin_token]
    ports: ["127.0.0.1:4000:4000", "4001:4001"]                  # Studio, Safe Shim
    volumes: ["flagmatrix-data:/data"]                           # apps, run history, screenshots

secrets:
  flagsmith_admin_token: { file: ./secrets/flagsmith_admin_token }
volumes:
  flagmatrix-data:
```

**3. Start it, open the Studio and run:**

```bash
docker compose up -d flagmatrix
```

Then open http://localhost:4000. The Studio walks you through setup:

1. connect to Flagsmith;
2. pick a project and environment;
3. enter the app URL;
4. describe your flow;
5. review the generated versions in plain English;
6. press **Run**.

If you'd rather keep config in a file than in clicks, mount a [`flagmatrix.yml`](flagmatrix/examples/flagmatrix.yml) at `/config/flagmatrix.yml`. Every option is covered in [configuration](flagmatrix/docs/configuration.md).

**4. Gate pull requests** with the same container:

```bash
docker compose run --rm flagmatrix check --server http://flagmatrix:4000 --app shop
```

Exit code `0` means every version passed and no test data reached Flagsmith. `1` means a version broke or data leaked. `2` is a config error, and `3` means something is unreachable. A full GitHub Actions workflow is in [`flagmatrix/examples/github-actions.yml`](flagmatrix/examples/github-actions.yml).

## Use it with npm

The CLI is [`flagmatrix`](https://www.npmjs.com/package/flagmatrix) on npm. Nothing needs installing:

```bash
npx flagmatrix@latest --help
```

```bash
export FLAGSMITH_API_URL=http://localhost:8000/api/v1
export FLAGSMITH_ADMIN_TOKEN=...            # or FLAGSMITH_ADMIN_TOKEN_FILE=secrets/flagsmith_admin_token
```

```bash
# Generate a matrix from what exists in Flagsmith
npx flagmatrix init --app-url http://localhost:3000 --project "Acme Shop" --environment Development --mobile --out matrix.json

# See which versions will be tested (runs nothing)
npx flagmatrix plan --matrix matrix.json

# Check config, Flagsmith, the token, the shim and the browser
npx flagmatrix doctor --config flagmatrix.yml
```

`check` can run in two modes:

- **Server mode (recommended).** Point it at a FlagMatrix server that's already running. The server owns the browsers and the token:
  ```bash
  npx flagmatrix check --server http://localhost:4000 --app shop
  ```
- **Local mode.** The browsers run on your own machine, so you need Chromium and a reachable Safe Shim. You can start the shim on its own with `docker run -p 4001:4001 -e FLAGSMITH_API_URL=... saadsurve1702/flagmatrix shim`.
  ```bash
  npx playwright install chromium
  npx flagmatrix check --matrix matrix.json --url http://localhost:3000 --shim-url http://localhost:4001
  ```

Both modes write an HTML report (`flagmatrix-report.html`). Add `--json` to get machine-readable output on stdout.

## Set it up with your AI coding agent

FlagMatrix ships an [Agent Skill](skills/flagmatrix-setup/SKILL.md), an open `SKILL.md` format that Claude Code, Codex, Cursor, Copilot and others understand. It teaches your agent how to add FlagMatrix to *your* project:

1. find your compose file and Flagsmith;
2. add the service;
3. write a `flagmatrix.yml` with a flow made from your app's real `data-testid`s;
4. wire any backend Flagsmith SDKs to the shim;
5. run `doctor` → `plan` → `check` and explain the results.

The skill never puts your admin token in a file the agent commits or prints.

**Option A: install the skill** in the project you want to test:

```bash
npx skills add Saad-Surve/flagmatrix --skill flagmatrix-setup
```

Then ask your agent: *"Set up FlagMatrix for this project."*

**Option B: paste this prompt.** It works with any agent, nothing to install:

```text
Add FlagMatrix (https://github.com/Saad-Surve/flagmatrix) to this project. Read and follow
https://raw.githubusercontent.com/Saad-Surve/flagmatrix/main/skills/flagmatrix-setup/SKILL.md
step by step. Ask me for the Flagsmith admin token instead of guessing it, never print it or commit it,
and finish by running `flagmatrix doctor` and `flagmatrix check` and summarising the result.
```

Agents that read docs on their own can start from [`llms.txt`](llms.txt). Agents working on the FlagMatrix code itself read [`AGENTS.md`](AGENTS.md).

## Try the demo

[`crave/`](crave/README.md) is a food-delivery app driven by a self-hosted Flagsmith. It has:

- three segments;
- six flags;
- a live A/B/C checkout experiment;
- a Node backend and a Java pricing service.

Two cross-segment bugs are planted in it on purpose. One command starts everything, including Flagsmith, the seed data and FlagMatrix:

```bash
cd crave && docker compose up --build
```

| URL | What |
| :--- | :--- |
| http://localhost:3000 | Crave. Use **Viewing as** to switch customer type, and **Behind the scenes** to see why each flag has its value |
| http://localhost:8000 | Flagsmith (`admin@flagmatrix.local` / `flagmatrix-demo`) |
| http://localhost:4000 | FlagMatrix Studio. Open **Crave** and press **Run 13 versions**; expect 10 passed and 3 failed |

Hosted demo: https://3-107-157-219.sslip.io. The video walkthrough is in [`crave/DEMO_SCRIPT.md`](crave/DEMO_SCRIPT.md).

## Repository

```
flagmatrix/          the product
  packages/contracts   shared types and JSON Schema (matrix, plan, report)
  packages/runner      matrix generation, Playwright runner, failure explanations, verification
  packages/studio      the Studio web UI and server (port 4000)
  packages/cli         the `flagmatrix` CLI published to npm
  shim/                the Safe Shim, Java 21 (port 4001)
  docs/  examples/     documentation and copy-paste examples
crave/               the demo app that uses FlagMatrix like an outside team would
skills/              the agent setup skill
.github/workflows/   CI, and a release on merge to main (Docker Hub, npm, AWS demo)
```

| Docs | |
| :--- | :--- |
| [Quickstart](flagmatrix/docs/quickstart.md) | From your compose file to a first run in five minutes |
| [Configuration](flagmatrix/docs/configuration.md) | Every environment variable and `flagmatrix.yml` field |
| [Server-side SDKs](flagmatrix/docs/server-side-sdks.md) | Node, Python, Go and Java wiring, with a one-request wiring test |
| [Browser-only apps](flagmatrix/docs/browser-apps.md) | Single-page apps, zero code changes |
| [CI](flagmatrix/docs/ci.md) | `flagmatrix check` in pipelines, exit codes |
| [Cloud and mobile browsers](flagmatrix/docs/cloud-browsers.md) | Remote Playwright and device grids |
| [Security](flagmatrix/docs/security.md) | Token scope, what is exposed, limitations |
| [Releasing](.github/RELEASING.md) | How a merge to main publishes and deploys |

MIT licensed. Built for Flagsmith Toggle Wars, Track 03.
