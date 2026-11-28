# AGENTS.md

These are instructions for coding agents that work on the FlagMatrix repository itself. To *install* FlagMatrix in another project, use [`skills/flagmatrix-setup/SKILL.md`](skills/flagmatrix-setup/SKILL.md) instead.

## What this repo is

FlagMatrix tests every Flagsmith flag × segment × experiment combination of a web app in real browsers, without polluting experiment data. The repo is a monorepo:

- `flagmatrix/` is the product, an npm workspaces monorepo on Node 22+ and TypeScript:
  - `packages/contracts`: zod types plus generated JSON Schema. This is the source of truth for the matrix, plan and report formats ([`CONTRACTS.md`](flagmatrix/packages/contracts/CONTRACTS.md)).
  - `packages/runner`: matrix generation from Flagsmith, the Playwright runner, failure explanations, verification and experiment impact.
  - `packages/studio`: the server (Studio UI, API and the embedded runner, on :4000). The UI is plain HTML, CSS and JS in `src/public/`, with no framework and no build step.
  - `packages/cli`: the `flagmatrix` CLI, bundled to `dist/flagmatrix.js` and published to npm.
  - `shim/`: the Safe Shim, Java 21 on the JDK HttpServer with Jackson and Maven, on :4001.
  - `Dockerfile`: one image containing the server, shim and CLI.
- `crave/` is the demo app (Node SSR `crave-web` plus Java `crave-pricing`) with a seeded, self-hosted Flagsmith. It uses FlagMatrix only through the image and `flagmatrix.yml`; it never imports product source.
- `skills/` holds the agent setup skill for end users.

## Build and test

```bash
cd flagmatrix && npm ci && npm run build && npm run typecheck && npm test
```

```bash
cd flagmatrix/shim && ./mvnw -B -ntp verify
```

```bash
cd crave/crave-web && npm test
```

To run the full demo end to end, use `cd crave && docker compose up --build -d`, then `docker compose --profile check run --rm check`. The expected result is 13 versions, 10 passed and 3 failed, with exit code 1. The failures are planted on purpose; do not "fix" them.

If you change `packages/contracts`, regenerate the schema with `npm run schema --workspace @flagmatrix/contracts` and commit it. CI fails if it's out of date.

## Rules

- **Keep the CLI exit codes:**

  | Code | Meaning |
  | :--- | :--- |
  | `0` | Pass |
  | `1` | Failure or data leak |
  | `2` | Config error |
  | `3` | Unreachable |

  Configuration precedence is CLI flag > env var > `flagmatrix.yml` > default.
- **The shim fails closed.** An unknown slot returns 409, preview identities are transient, `metadata.experiment` is stripped and event batches are blocked. Keep those guarantees and their tests.
- **Never log or print tokens:** the Flagsmith admin token or the Studio token.
- **Crave keeps its test hooks.** It must keep the `data-testid`s `add-to-cart-0`, `open-checkout`, `place-order` and `order-confirmed`, and the two planted bugs.
- **User-facing text is plain English and sentence case.** Failure captions are one sentence a product manager can read.
- **Merging to `main` releases:**
  - the Docker image is built and pushed;
  - npm is published if `packages/cli/package.json` has a new version;
  - the AWS demo is deployed.

  See [`.github/RELEASING.md`](.github/RELEASING.md). Bump the CLI version to publish CLI changes.
