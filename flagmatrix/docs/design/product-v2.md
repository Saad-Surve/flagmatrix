# FlagMatrix product v2 — design

Status: accepted (orchestrator, 27 Nov 2026). This is the working spec every part of
`flagmatrix/` is built to. Where code and this file disagree, fix one of them.

## 1. North star

A founder already runs self-hosted Flagsmith with docker compose. They add **one service**:

```yaml
  flagmatrix:
    image: flagmatrix/flagmatrix:latest        # or: build: ./path/to/flagmatrix
    environment:
      FLAGSMITH_API_URL: http://flagsmith:8000/api/v1
      FLAGSMITH_ADMIN_TOKEN_FILE: /run/secrets/flagsmith_admin_token   # or FLAGSMITH_ADMIN_TOKEN
    ports: ["4000:4000", "4001:4001"]
    volumes: ["flagmatrix-data:/data"]
```

…open `http://localhost:4000`, and the Studio walks them through: Flagsmith connection check →
pick project + environment (from the admin API) → app URL → flow (steps) → review the generated
matrix (their real flags, segments and experiments, in plain English) → Run. Their app's
server-side SDK points at the shim (`:4001`) and uses `fm:<slot>:<user>` identities in preview
tiles; browser-only apps need no changes.

## 2. Packaging

- **One image, `flagmatrix`**, built from `flagmatrix/Dockerfile`, based on the official
  Playwright image (`mcr.microsoft.com/playwright:v1.65.1-noble`, matching the npm `playwright`
  version, so Chromium is already inside). It adds a `jlink`-trimmed Java 21 runtime for the shim.
- Two processes, started by `flagmatrix/docker/entrypoint.sh` (exits if either dies, forwards
  SIGTERM):
  1. **Safe Shim** (Java, `flagmatrix/shim/`) on `:4001` (`FLAGMATRIX_SHIM_PORT`).
  2. **FlagMatrix server** (Node, `packages/studio`) on `:4000` (`PORT` / `FLAGMATRIX_PORT`):
     the Studio UI + API **with the runner engine embedded in-process** (no separate runner
     service any more; `packages/runner` is a library).
- A second build target `flagmatrix-shim` (Java only, `flagmatrix/shim/Dockerfile`) exists for
  teams who want to run the shim next to their app separately. Documented as advanced.

## 3. Configuration

Precedence: **CLI flag > environment variable > `flagmatrix.yml` > default.** `${VAR}` and
`${VAR:-default}` are interpolated in `flagmatrix.yml` string values. Validation errors list
every problem with its path, e.g. `flagmatrix.yml: apps[0].url: must be a URL (got "shop:3000")`.

### Environment variables

| Variable | Default | Used by | Meaning |
| :--- | :--- | :--- | :--- |
| `FLAGSMITH_API_URL` | `http://localhost:8000/api/v1` | shim, server, CLI | Flagsmith API the shim forwards to; also the admin API unless overridden |
| `FLAGSMITH_ADMIN_API_URL` | = `FLAGSMITH_API_URL` | server, CLI | Admin API base |
| `FLAGSMITH_ADMIN_TOKEN` / `FLAGSMITH_ADMIN_TOKEN_FILE` | — | server, CLI | Admin API token (file: whole file content trimmed, or a `KEY=value` line) |
| `FLAGSMITH_BROWSER_API_URL` | `http://localhost:8000/api/v1` | server, CLI | Flagsmith URL as the app's *browser* code sees it (tiles reroute it to the shim). Per-app override in yml/Studio |
| `FLAGMATRIX_CONFIG` | `/config/flagmatrix.yml` if present, else `./flagmatrix.yml` if present | server, CLI | Config file |
| `FLAGMATRIX_DATA_DIR` | `/data` in the image, `./.flagmatrix` otherwise | server | Studio-created apps, matrices, run history, screenshots |
| `FLAGMATRIX_SHIM_URL` | `http://localhost:4001` | server, CLI | How the runner reaches the shim |
| `FLAGMATRIX_PORT` (alias `PORT`) | `4000` | server | Studio port |
| `FLAGMATRIX_SHIM_PORT` (alias `PORT` when running the shim alone) | `4001` | shim | Shim port |
| `FLAGMATRIX_MAX_WORKERS` | `4` | runner | Parallel browser contexts |
| `FLAGMATRIX_CHROMIUM_PATH` | Playwright default | runner | Chromium executable |
| `FLAGMATRIX_BROWSER_WS_ENDPOINT` | — | runner | Connect to a remote Playwright browser server (`chromium.connect`) instead of launching — local `npx playwright run-server`, Sauce Labs, BrowserStack… |
| `FLAGMATRIX_BROWSER_CONNECT_HEADERS` | — | runner | JSON object of headers for the remote connect (credentials stay in env) |
| `FLAGMATRIX_PUBLIC_URL` | — | server | Studio URL **as Flagsmith reaches it**; when set, the Studio can register the live re-run webhook |
| `FLAGMATRIX_STUDIO_TOKEN` | — | server | If set, the Studio UI/API require it (basic auth password or `Authorization: Bearer`) |

Old names that are gone: `MATRIX_PATH`, `ARTIFACTS_DIR`, `MAX_WORKERS`, `FLAGMATRIX_APPS`,
`FLAGMATRIX_SEED_FILE`, `CRAVE_PUBLIC_URL`, `RUNNER_URL`, `FLAGMATRIX_ADMIN_TOKEN` (demo-isms).

### `flagmatrix.yml`

Schema: `Config` in `packages/contracts/src/config.ts` (zod); loader `loadConfig()` in
`packages/runner/src/config.ts`.

```yaml
version: 1
flagsmith:
  apiUrl: http://flagsmith:8000/api/v1
  adminTokenFile: /run/secrets/flagsmith_admin_token   # or adminToken: ${FLAGSMITH_ADMIN_TOKEN}
  browserApiUrl: http://localhost:8000/api/v1
runner:
  maxWorkers: 4
  # browserWsEndpoint: ws://playwright:3000/
apps:
  - id: shop                                 # lowercase id
    name: Acme Shop
    url: http://shop:3000                    # how FlagMatrix's browsers reach the app
    publicUrl: http://localhost:3000         # optional "open app" link for humans
    flagsmith:
      project: Acme Shop                     # name or numeric id
      environment: Development               # name, numeric id, or client-side key
      # environmentKey: ser.xxx / client key also accepted directly
      # browserApiUrl: override
    matrix: ./matrices/shop.matrix.json      # optional; relative to this file. Absent = generated from Flagsmith
    generate:                                # used when matrix is absent (or "Regenerate" in Studio)
      features: [checkout_flow]              # extra flags to force; flags in running experiments are always included
      mobile: true                           # add a 390x844 mobile tile for the riskiest combination
    flows:                                   # used when generating; same Flow schema as matrix.json
      - id: checkout
        label: Checkout
        steps: [...]
```

Apps created in the Studio are stored in `$FLAGMATRIX_DATA_DIR/apps.json` (+ `matrices/<id>.json`)
and are editable there; apps from `flagmatrix.yml` are shown as "managed in flagmatrix.yml".

## 4. Library API (`@flagmatrix/runner`)

```ts
export { RunnerEngine } // options: shimUrl, artifactsDir, maxWorkers, chromiumPath, browserWsEndpoint, browserConnectHeaders, browserFlagsmithUrl, admin?: AdminConfig
export function loadConfig(opts?: { env?, path?, cwd? }): Promise<ResolvedConfig>   // throws ConfigError (message lists every issue)
export class ConfigError extends Error { issues: string[] }
export class FlagsmithAdmin {          // thin admin REST client, paginates, readable errors
  constructor(opts: { apiUrl: string; token: string })
  check(): Promise<{ ok: true; organisations: Org[] } | { ok: false; reason: "unreachable" | "unauthorized" | "error"; message: string }>
  listOrganisations(): Promise<{ id: number; name: string }[]>
  listProjects(orgId?: number): Promise<{ id: number; name: string; organisation: number }[]>
  listEnvironments(projectId: number): Promise<{ id: number; name: string; apiKey: string; projectId: number }[]>
  resolveEnvironment(ref: { project?: string | number; environment?: string | number; environmentKey?: string }): Promise<EnvironmentRef>
  describeEnvironment(environmentKey: string): Promise<EnvironmentCatalog>
}
// EnvironmentCatalog = { environment: EnvironmentRef,
//   features: { name, description?, type: "STANDARD"|"MULTIVARIATE", enabled, value, variants: {value, weight}[], tags?: string[] }[],
//   segments: { id, name, description?, rules, plainEnglish: string /* "plan is free and city tier is metro" */, priorityByFeature: Record<string, number> }[],
//   experiments: { id, name, feature, status, variants: { value, label, weight }[], metrics: string[] }[] }
export function describeSegment(rules): string        // plain English for segment rules
export function generateMatrix(opts: { admin: FlagsmithAdmin; environmentKey: string; appUrl: string;
  browserApiUrl?: string; flows: Flow[]; features?: string[]; mobile?: boolean; name?: string;
  sourceMatrix?: Matrix /* to remap extra tiles */ }): Promise<{ matrix: Matrix; warnings: string[]; notes: string[] }>
  // generated persona values carry `description` (plain English) and `segments`; flag dimensions carry `description` and `experiment`
export class RunHistory {             // JSON files under <dataDir>/runs/<appId>/<runId>.json
  constructor(dir: string)
  save(appId: string, report: RunReport): Promise<void>
  list(appId: string, limit?: number): Promise<RunSummary[]>   // newest first: runId, flowId, startedAt, finishedAt, summary, experimentSafe, failingTiles: {slotId,label,caption}[]
  get(appId: string, runId: string): Promise<RunReport | null>
}
export { generatePlan, getFlow, fetchVerification, computeExperimentImpacts, fetchRunningExperiments }
```

Runs are per app: the engine receives the admin config and environment key per run
(`engine.run(matrix, { flowId, environmentKey, admin })`), not from global env, so one server
serves several apps/environments.

## 5. Server HTTP API (`packages/studio`, port 4000)

All JSON. Errors: `{ error: "<code>", message: "<plain English>" }`.

| Method & path | Purpose |
| :--- | :--- |
| `GET /health` | liveness (also reports shim reachability) |
| `GET /api/setup` | `{ flagsmith: { apiUrl, tokenConfigured, status: "ok"|"unreachable"|"unauthorized"|"missing_token", message }, shim: { url, ok }, apps: AppSummary[] }` |
| `GET /api/flagsmith/projects` | projects (all organisations) |
| `GET /api/flagsmith/projects/:id/environments` | environments |
| `GET /api/apps` / `POST /api/apps` / `PUT /api/apps/:id` / `DELETE /api/apps/:id` | apps (yml-managed ones are read-only → 409) |
| `GET /api/apps/:id` | app + `catalog` (EnvironmentCatalog) + `matrix` + `plan` preview with plain-English tile descriptions |
| `POST /api/apps/:id/matrix/generate` | (re)generate the matrix from Flagsmith |
| `PUT /api/apps/:id/matrix` | save an edited matrix (validated) |
| `POST /api/apps/:id/runs` | start a run `{ flowId?, strategy?, mobile? }` → `202 { runId }` (409 if busy) |
| `GET /api/apps/:id/runs` | history (RunSummary[]) |
| `GET /api/apps/:id/runs/:runId` | full RunReport |
| `POST /api/run` | CI entry point used by `flagmatrix check --server`: `{ app, flowId? }` → waits, returns `{ report }` |
| `GET /api/state` | engine state |
| `WS /ws` | live RunEvents + `flagsmith_change` |
| `POST /api/flagsmith-webhook` | Flagsmith webhook → debounced re-run of the matching app |
| `POST /api/apps/:id/webhook` | register the Flagsmith webhook for this app's environment (needs `FLAGMATRIX_PUBLIC_URL`) |
| `GET /artifacts/...` | screenshots |

## 6. Studio information design (for a non-technical PM)

Vocabulary on screen: **App**, **Flow** ("Add to cart → Checkout → Place order"), **Version** (a
tile: "Free plan users in metro cities who get the *Express sheet* checkout"), **Flag**, **Variant**,
**Segment**, **Experiment**. Never show `slot_3`, `fm:`, raw JSON or trait maps by default (they live
behind a "Technical details" disclosure).

Screens: 1) First-run setup (connect → project/environment → app URL → flow → review → run).
2) App home: what will be tested (flags/variants, segments in plain English with priority,
experiments with traffic split), Run button, latest result headline. 3) Run view: grid of versions,
each tile = screenshot + one-line who/what + status; failing tile → detail drawer with the
annotated screenshot (covering element outlined), the sentence, the step that failed, and the
experiment consequence. 4) Run history. Safety badge copy: **"No test data reached your
experiment"** + "Flagsmith confirms 0 test users and 0 experiment events were stored during this run."

## 7. CLI (`flagmatrix` on npm, not published)

`flagmatrix init | plan | check | doctor` with `--help` per command and `--json`.
`check` modes: `--server <studio url> --app <id>` (CI against a running FlagMatrix container) or
local (`--matrix`, `--url`, `--shim-url`). Exit codes: `0` all versions passed and experiment-safe,
`1` a version failed or data leaked, `2` usage/config error, `3` infrastructure error (Flagsmith,
shim, server or browser unreachable).

## 8. Shim

Java 21, `flagmatrix/shim/` (Maven wrapper). HTTP protocol unchanged from `CONTRACTS.md` §4.
The Plan is validated against `packages/contracts/schema/plan.schema.json`, generated from zod
(`npm run schema --workspace @flagmatrix/contracts`); cross-field rules (unique slot ids) are
checked in code. See `docs/decisions/0001-shim-language.md`.
