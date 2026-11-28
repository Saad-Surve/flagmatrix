# Configuration

Precedence, highest first: **CLI flag > environment variable > `flagmatrix.yml` > default.**

## Environment variables

| Variable | Default | Used by | Meaning |
| :--- | :--- | :--- | :--- |
| `FLAGSMITH_API_URL` | `http://localhost:8000/api/v1` | shim, server, CLI | Flagsmith API the shim forwards to. Also the admin API unless overridden. The image runs shim and server in one container, so both read it |
| `FLAGSMITH_ADMIN_API_URL` | same as `FLAGSMITH_API_URL` | server, CLI | Admin API base |
| `FLAGSMITH_ADMIN_TOKEN` | none | server, CLI | Admin token (Organisation API key or user token) |
| `FLAGSMITH_ADMIN_TOKEN_FILE` | none | server, CLI | File holding the token: the whole trimmed content, or `NAME=value` lines (the first name ending in `TOKEN` is used; `export` and quotes are allowed). Ignored if `FLAGSMITH_ADMIN_TOKEN` is set. A missing or empty file is a configuration error |
| `FLAGSMITH_ADMIN_AUTH_SCHEME` | auto | server, CLI | `Api-Key` or `Token`. Auto: a token containing `.` is tried as `Api-Key`, otherwise as `Token`; on a 401 the other scheme is tried once |
| `FLAGSMITH_ENVIRONMENT_KEY` | none | CLI, runner | Client-side environment key used for verification when the matrix has none (or only a placeholder) |
| `FLAGSMITH_BROWSER_API_URL` | `http://localhost:8000/api/v1` | server, CLI | Flagsmith URL as the app's browser code sees it. Tiles reroute it to the shim. Per-app override available |
| `FLAGMATRIX_CONFIG` | `/config/flagmatrix.yml` if present, else `./flagmatrix.yml` if present | server, CLI | Config file path. An explicit path that does not exist is an error; with discovery and no file, environment variables alone are used |
| `FLAGMATRIX_DATA_DIR` | `/data` if that directory exists (the image sets it), else `./.flagmatrix` | server | Studio-created apps, matrices, run history, screenshots |
| `FLAGMATRIX_SHIM_URL` | `http://localhost:4001` (the image sets `http://127.0.0.1:4001`) | server, CLI | How the runner reaches the shim |
| `FLAGMATRIX_PORT` (alias `PORT`) | `4000` | server | Studio and API port |
| `FLAGMATRIX_SHIM_PORT` (alias `PORT` when running the shim alone) | `4001` | shim | Shim port |
| `FLAGMATRIX_MAX_WORKERS` | `4` | runner | Parallel browser contexts. Positive integer |
| `FLAGMATRIX_CHROMIUM_PATH` | Playwright default | runner | Chromium executable |
| `FLAGMATRIX_BROWSER_WS_ENDPOINT` | none | runner | Connect to a remote Playwright server instead of launching Chromium. See [cloud browsers](cloud-browsers.md) |
| `FLAGMATRIX_BROWSER_CONNECT_HEADERS` | none | runner | JSON object of headers for that connection |
| `FLAGMATRIX_PUBLIC_URL` | none | server | Studio URL as Flagsmith reaches it. Enables registering the live re-run webhook (yml: `studio.publicUrl`) |
| `FLAGMATRIX_STUDIO_TOKEN` | none | server | If set, the Studio UI and API require it (basic-auth password or `Authorization: Bearer`). `/health` and the webhook endpoint stay open (yml: `studio.token`) |
| `FLAGMATRIX_SHIM_JAVA_OPTS` | `-XX:+UseSerialGC -XX:MaxRAMPercentage=25 -XX:TieredStopAtLevel=1 -Xshare:auto -Xlog:cds=off -Xlog:cds+dynamic=off` | image entrypoint | JVM flags for the shim |
| `FLAGMATRIX_VERIFY_SETTLE_MS` | `1500` | runner | Wait before the post-run experiment event count |
| `FLAGMATRIX_RUN_WAIT_MS` | `900000` (15 min) | server | How long `POST /api/run` (used by `flagmatrix check --server`) waits for an in-progress run, e.g. a live re-run, before giving up |

## `flagmatrix.yml`

Looked up via `FLAGMATRIX_CONFIG`, then `/config/flagmatrix.yml`, then `./flagmatrix.yml`. In compose, mount it: `volumes: ["./flagmatrix.yml:/config/flagmatrix.yml:ro"]`. The file is optional; everything can be set in the Studio or with environment variables.

```yaml
version: 1
flagsmith:
  apiUrl: http://flagsmith:8000/api/v1
  adminTokenFile: /run/secrets/flagsmith_admin_token   # or adminToken: ${FLAGSMITH_ADMIN_TOKEN}
  adminAuthScheme: Api-Key                             # optional: Api-Key | Token
  browserApiUrl: http://localhost:8000/api/v1
runner:
  maxWorkers: 4
  # chromiumPath: /usr/bin/chromium
  # browserWsEndpoint: ws://playwright:3000/
studio:
  # publicUrl: http://flagmatrix:4000
  # token: ${FLAGMATRIX_STUDIO_TOKEN}
apps:
  - id: shop
    name: Acme Shop
    url: http://shop:3000
    publicUrl: http://localhost:3000
    flagsmith:
      project: Acme Shop
      environment: Development
    matrix: ./matrices/shop.matrix.json
    generate:
      features: [checkout_flow]
      mobile: true
    flows:
      - id: checkout
        label: Checkout
        steps: [...]
```

### Fields

| Path | Type | Default | Meaning |
| :--- | :--- | :--- | :--- |
| `version` | `1` | `1` | Schema version |
| `flagsmith.apiUrl` | URL | `FLAGSMITH_API_URL` | Flagsmith API (shim upstream and admin API). The admin API base can only be overridden with `FLAGSMITH_ADMIN_API_URL` |
| `flagsmith.adminToken` | string | none | Token. Use `${FLAGSMITH_ADMIN_TOKEN}` rather than a literal. Set this or `adminTokenFile`, not both (config error) |
| `flagsmith.adminTokenFile` | path | none | Token file, relative to the yml. `FLAGSMITH_ADMIN_TOKEN` and `FLAGSMITH_ADMIN_TOKEN_FILE` override both |
| `flagsmith.adminAuthScheme` | `Api-Key` or `Token` | auto | Override auth scheme detection |
| `flagsmith.browserApiUrl` | URL | `FLAGSMITH_BROWSER_API_URL` | Flagsmith URL as browsers see it |
| `runner.maxWorkers` | integer | `4` | Parallel contexts |
| `runner.chromiumPath` | path | none | Chromium executable (`FLAGMATRIX_CHROMIUM_PATH` wins) |
| `runner.browserWsEndpoint` | ws URL | none | Remote Playwright server (`FLAGMATRIX_BROWSER_WS_ENDPOINT` wins) |
| `studio.publicUrl` | URL | none | Same as `FLAGMATRIX_PUBLIC_URL` (env wins) |
| `studio.token` | string | none | Same as `FLAGMATRIX_STUDIO_TOKEN` (env wins) |
| `apps[].id` | lowercase id | required | Letters, digits, `_`, `-` |
| `apps[].name` | string | the id | Display name |
| `apps[].url` | URL | required | How FlagMatrix's browsers reach the app |
| `apps[].publicUrl` | URL | none | "Open app" link for humans |
| `apps[].flagsmith.project` | name or id | none | Flagsmith project. |
| `apps[].flagsmith.environment` | name, id or client key | none | Flagsmith environment |
| `apps[].flagsmith.environmentKey` | string | none | Client-side environment key, used directly |
| `apps[].flagsmith.browserApiUrl` | URL | `flagsmith.browserApiUrl` | Per-app override. Must equal what this app's browser SDK uses |
| `apps[].matrix` | path | none | Matrix file, relative to the yml. If absent, generated from Flagsmith |
| `apps[].generate.features` | string[] | `[]` | Extra flags to force. Flags in running experiments are always included |
| `apps[].generate.mobile` | boolean | `false` | Add a 390×844 tile for the riskiest combination |
| `apps[].flows` | Flow[] | none | Flows used when generating. Same schema as in a matrix file |

An app needs at least one of: `matrix`, `flows`, or `flagsmith.project` / `environment` / `environmentKey`. Duplicate app ids are rejected. Unknown keys are ignored.

Flow steps (`goto`, `click`, `fill`, `expectVisible`, `expectText`) and the matrix file format are defined in [`packages/contracts/CONTRACTS.md`](../packages/contracts/CONTRACTS.md).

### Interpolation

`${VAR}` and `${VAR:-default}` are expanded in string values. An unset `${VAR}` with no default becomes an empty string, and an empty value counts as not set: a required field that ends up empty is reported as invalid, with a note that the variable is not set.

### Validation errors

Every problem is reported at once, with its path. `flagmatrix doctor` prints:

```
✗ config: bad.yml: apps[0].id: lowercase letters, digits, _ or - (got "Shop App")
✗ config: bad.yml: apps[0].url: must be a URL (got "shop:3000")
```

The server prints `FlagMatrix cannot start:` followed by the same lines and exits `2`. The CLI exits `2`.

## Apps from the Studio versus the file

Apps created in the Studio are stored in the data volume and are editable there. Apps from `flagmatrix.yml` are read-only in the Studio (the API returns `409 read_only` on edit); change the file and restart. An app id must be unique across both.

## Data volume layout

`FLAGMATRIX_DATA_DIR` (`/data` in the image):

| Path | Contents |
| :--- | :--- |
| `apps.json` | Apps created in the Studio |
| `secrets.json` | Webhook secrets registered through the Studio |
| `matrices/<appId>.json` | Matrix for each Studio app |
| `runs/<appId>/<runId>.json` | Run history (full reports) |
| `artifacts/<runId>/<slotId>/<step>.jpg` | Screenshots, served at `/artifacts/...` |

The container runs as uid 1001. A bind mount must be writable by that user; a named volume works as is.

## Ports, health and API

| Port | Process | Health |
| :--- | :--- | :--- |
| `4000` | FlagMatrix server (Studio, API, runner) | `GET /health` returns `{"ok":true,"shim":{"url":...,"ok":true}}`; never needs the Studio token |
| `4001` | Safe Shim | `GET /__flagmatrix/health` returns `{"ok":true}`; also `/__flagmatrix/plan` and `/__flagmatrix/stats` |

The image has a built-in `HEALTHCHECK` on both. `docker run saadsurve1702/flagmatrix` (or `server`) starts both processes and exits if either stops; `shim` starts only the shim; any other arguments run the CLI (`docker run saadsurve1702/flagmatrix check --help`).

Server API used by the CLI and CI: `POST /api/run` with `{"app":"<id>","flowId":"<id>"}` returns `{"report": ...}`, and answers `409 busy` when a run is already in progress. `GET /api/state` says whether a run is active. Other endpoints (`/api/setup`, `/api/apps...`) back the Studio and are listed in [`CONTRACTS.md`](../packages/contracts/CONTRACTS.md).
