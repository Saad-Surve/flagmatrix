# Configuration

Precedence, highest first: **CLI flag > environment variable > `flagmatrix.yml` > default.**

## Environment variables

| Variable | Default | Used by | Meaning |
| :--- | :--- | :--- | :--- |
| `FLAGSMITH_API_URL` | `http://localhost:8000/api/v1` | shim, server, CLI | Flagsmith API the shim forwards to. Also the admin API unless overridden |
| `FLAGSMITH_ADMIN_API_URL` | same as `FLAGSMITH_API_URL` | server, CLI | Admin API base |
| `FLAGSMITH_ADMIN_TOKEN` | none | server, CLI | Admin token (Organisation API key or user token) |
| `FLAGSMITH_ADMIN_TOKEN_FILE` | none | server, CLI | File holding the token: the whole trimmed content, or a `KEY=value` line |
| `FLAGSMITH_ADMIN_AUTH_SCHEME` | auto | server, CLI | `Api-Key` or `Token`. Auto: a token containing `.` is `Api-Key`, otherwise `Token` |
| `FLAGSMITH_BROWSER_API_URL` | `http://localhost:8000/api/v1` | server, CLI | Flagsmith URL as the app's browser code sees it. Tiles reroute it to the shim. Per-app override available |
| `FLAGMATRIX_CONFIG` | `/config/flagmatrix.yml` if present, else `./flagmatrix.yml` if present | server, CLI | Config file path |
| `FLAGMATRIX_DATA_DIR` | `/data` in the image, `./.flagmatrix` otherwise | server | Studio-created apps, matrices, run history, screenshots |
| `FLAGMATRIX_SHIM_URL` | `http://localhost:4001` | server, CLI | How the runner reaches the shim |
| `FLAGMATRIX_PORT` (alias `PORT`) | `4000` | server | Studio and API port |
| `FLAGMATRIX_SHIM_PORT` (alias `PORT` when running the shim alone) | `4001` | shim | Shim port |
| `FLAGMATRIX_MAX_WORKERS` | `4` | runner | Parallel browser contexts |
| `FLAGMATRIX_CHROMIUM_PATH` | Playwright default | runner | Chromium executable |
| `FLAGMATRIX_BROWSER_WS_ENDPOINT` | none | runner | Connect to a remote Playwright server instead of launching Chromium. See [cloud browsers](cloud-browsers.md) |
| `FLAGMATRIX_BROWSER_CONNECT_HEADERS` | none | runner | JSON object of headers for that connection |
| `FLAGMATRIX_PUBLIC_URL` | none | server | Studio URL as Flagsmith reaches it. Enables registering the live re-run webhook |
| `FLAGMATRIX_STUDIO_TOKEN` | none | server | If set, the Studio UI and API require it (basic-auth password or `Authorization: Bearer`) |
| `FLAGMATRIX_SHIM_JAVA_OPTS` | `-XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xms32m -Xmx256m` | image entrypoint | JVM flags for the shim |

## `flagmatrix.yml`

Looked up via `FLAGMATRIX_CONFIG`, then `/config/flagmatrix.yml`, then `./flagmatrix.yml`. In compose, mount it: `volumes: ["./flagmatrix.yml:/config/flagmatrix.yml:ro"]`. The file is optional; everything can be set in the Studio.

```yaml
version: 1
flagsmith:
  apiUrl: http://flagsmith:8000/api/v1
  adminTokenFile: /run/secrets/flagsmith_admin_token   # or adminToken: ${FLAGSMITH_ADMIN_TOKEN}
  adminAuthScheme: Api-Key                             # optional: Api-Key | Token
  browserApiUrl: http://localhost:8000/api/v1
runner:
  maxWorkers: 4
  # browserWsEndpoint: ws://playwright:3000/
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
| `version` | `1` | required | Schema version |
| `flagsmith.apiUrl` | URL | `FLAGSMITH_API_URL` | Flagsmith API (shim upstream and admin API) |
| `flagsmith.adminApiUrl` | URL | `FLAGSMITH_ADMIN_API_URL` or `apiUrl` | Admin API base (name inferred from the env var; confirm in the schema) |
| `flagsmith.adminToken` | string | none | Token. Use `${FLAGSMITH_ADMIN_TOKEN}` rather than a literal |
| `flagsmith.adminTokenFile` | path | none | Token file. Only one of `adminToken` and `adminTokenFile` |
| `flagsmith.adminAuthScheme` | `Api-Key` or `Token` | auto | Override auth scheme detection |
| `flagsmith.browserApiUrl` | URL | `FLAGSMITH_BROWSER_API_URL` | Flagsmith URL as browsers see it |
| `runner.maxWorkers` | integer | `4` | Parallel contexts |
| `runner.browserWsEndpoint` | ws URL | none | Remote Playwright server |
| `apps[].id` | lowercase id | required | Letters, digits, `_`, `-` |
| `apps[].name` | string | the id | Display name |
| `apps[].url` | URL | required | How FlagMatrix's browsers reach the app |
| `apps[].publicUrl` | URL | none | "Open app" link for humans |
| `apps[].flagsmith.project` | name or id | required unless `environmentKey` | Flagsmith project |
| `apps[].flagsmith.environment` | name, id or client key | required unless `environmentKey` | Flagsmith environment |
| `apps[].flagsmith.environmentKey` | string | none | Client-side environment key, used directly |
| `apps[].flagsmith.browserApiUrl` | URL | `flagsmith.browserApiUrl` | Per-app override. Must equal what this app's browser SDK uses |
| `apps[].matrix` | path | none | Matrix file, relative to the yml. If absent, generated from Flagsmith |
| `apps[].generate.features` | string[] | `[]` | Extra flags to force. Flags in running experiments are always included |
| `apps[].generate.mobile` | boolean | `false` | Add a 390×844 tile for the riskiest combination |
| `apps[].flows` | Flow[] | none | Flows used when generating. Same schema as in a matrix file |

Flow steps (`goto`, `click`, `fill`, `expectVisible`, `expectText`) and the matrix file format are defined in [`packages/contracts/CONTRACTS.md`](../packages/contracts/CONTRACTS.md).

### Interpolation

`${VAR}` and `${VAR:-default}` are expanded in string values. An unset `${VAR}` with no default is a validation error.

### Validation errors

Every problem is reported at once, with its path:

```
flagmatrix.yml: 3 problems
  apps[0].url: must be a URL (got "shop:3000")
  apps[1].id: must be lowercase letters, digits, "_" or "-" (got "Shop App")
  flagsmith.adminToken: set either adminToken or adminTokenFile, not both
```

The server exits non-zero at startup on an invalid file. The CLI exits `2`.

## Apps from the Studio versus the file

Apps created in the Studio are stored in the data volume and are editable there. Apps from `flagmatrix.yml` appear as "managed in flagmatrix.yml" and are read-only in the Studio (the API returns 409 on edit).

## Data volume layout

`FLAGMATRIX_DATA_DIR` (`/data` in the image):

| Path | Contents |
| :--- | :--- |
| `apps.json` | Apps created in the Studio |
| `matrices/<appId>.json` | Matrix for each Studio app |
| `runs/<appId>/<runId>.json` | Run history (full reports) |
| `artifacts/` | Screenshots served at `/artifacts` (exact subpath may differ) |

The container runs as uid 1001. A bind mount must be writable by that user; a named volume works as is.
