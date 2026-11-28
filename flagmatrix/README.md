# FlagMatrix

FlagMatrix shows every feature-flag × user-segment version of your app side by side, clicks through your key flow in all of them at once, and tells you in plain English which combination breaks. It does this without polluting your Flagsmith experiment data.

It is built for teams that run self-hosted [Flagsmith](https://github.com/Flagsmith/flagsmith) with Docker Compose. You add one service.

![FlagMatrix Studio](docs/images/studio.png)

```
Free plan, metro city · Express sheet checkout   FAILED  "Loyalty upsell bar covers Place Order button."
every other version                              passed  order confirmed
No test data reached your experiment — Flagsmith confirms 0 test users and 0 experiment events were stored.
```

## The 30-second pitch

When you run flags and experiments, you do not ship one app. You ship every combination of variant × segment, and nobody tests most of them. FlagMatrix:

1. Reads your real flags, segments and experiments from the Flagsmith admin API.
2. Builds a grid of versions (a "matrix") and opens each one in its own isolated browser context.
3. Replays a flow ("Add to cart → Checkout → Place order") in every version in parallel.
4. Explains each failure in a sentence, with an annotated screenshot.
5. Keeps experiment data clean with the **Safe Shim**, then asks Flagsmith to confirm that nothing was stored.

## Add it to your compose file

```yaml
services:
  flagmatrix:
    image: saadsurve1702/flagmatrix:latest        # or: build: ./flagmatrix
    environment:
      FLAGSMITH_API_URL: http://flagsmith:8000/api/v1
      FLAGSMITH_ADMIN_TOKEN_FILE: /run/secrets/flagsmith_admin_token
    secrets: [flagsmith_admin_token]
    ports: ["127.0.0.1:4000:4000", "4001:4001"]
    volumes: ["flagmatrix-data:/data"]

secrets:
  flagsmith_admin_token:
    file: ./secrets/flagsmith_admin_token

volumes:
  flagmatrix-data:
```

Open <http://localhost:4000>. The Studio checks the Flagsmith connection, lets you pick a project and environment, asks for your app URL and a flow, shows the generated matrix in plain English, and runs it. The full walk-through is in the [quickstart](docs/quickstart.md). A commented version of this snippet is in [`examples/docker-compose.flagmatrix.yml`](examples/docker-compose.flagmatrix.yml).

## How it works

```
                 ┌────────────────────── flagmatrix container ──────────────────────┐
                 │                                                                  │
  Studio / CLI ──┼─▶ FlagMatrix server :4000 ── Playwright (isolated contexts) ──┐  │
  (you, CI)      │      │  reads flags, segments, experiments                    │  │
                 │      ▼                                                        ▼  │
                 │   Flagsmith admin API                              your app (per version)
                 │      ▲                                                  │        │
                 │      │ verifies 0 identities, 0 events          browser SDK / server SDK
                 │      │                                                  │        │
                 │   Safe Shim :4001 ◀────────────────────────────────────┘        │
                 │      │ forces transient identity + flag variants,               │
                 │      │ strips metadata.experiment, blocks event batches,        │
                 │      │ 409 for unknown slots                                    │
                 └──────┼───────────────────────────────────────────────────────────┘
                        ▼
                   Flagsmith API (real segment evaluation, nothing stored)
```

- Each version is a "slot". Browser-only apps need no changes: the runner reroutes SDK traffic to the shim. Server-side SDKs point at the shim and build the identity `fm:<slot>:<user>` when the request carries the `fm_slot` cookie.
- Non-preview traffic passes through the shim untouched.
- After the run, FlagMatrix asks the Flagsmith admin API whether any `fm:` identities were stored and whether the experiment event counter moved. Exit code `0` requires both to be zero.

## Documentation

| Doc | Read it to |
| :--- | :--- |
| [Quickstart](docs/quickstart.md) | Go from your existing compose file to a first run in 5 minutes |
| [Configuration](docs/configuration.md) | Look up environment variables and every `flagmatrix.yml` field |
| [Server-side SDKs](docs/server-side-sdks.md) | Integrate Node, Python, Go or Java backends |
| [Browser-only apps](docs/browser-apps.md) | Test SPAs with zero code changes |
| [CI](docs/ci.md) | Gate pull requests with `flagmatrix check` |
| [Cloud and mobile browsers](docs/cloud-browsers.md) | Run tiles on a remote Playwright server |
| [Security](docs/security.md) | Token scope, exposure, limitations |

CI workflow example: [`examples/github-actions.yml`](examples/github-actions.yml). For a complete working example (Flagsmith, apps, matrices and CI wired together), see [`../crave/`](../crave/).
