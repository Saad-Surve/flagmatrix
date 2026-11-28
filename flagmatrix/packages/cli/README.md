# flagmatrix

Test every combination of your [Flagsmith](https://flagsmith.com) flags, segments and experiments in real browsers, and prove that no test data reached your experiments.

FlagMatrix builds a matrix of **versions of your app** ("free-plan users in metro cities who get the *Express sheet* checkout"), replays a click-through flow on each one in a real browser, and tells you which versions are broken. Preview traffic goes through the **Safe Shim**, which forces flag values without recording exposures, so your A/B test data stays clean. After each run FlagMatrix asks Flagsmith itself and reports **"No test data reached your experiment"**, or fails the run.

This package is the command-line client. It needs:

- Node.js 22 or newer
- a Flagsmith (self-hosted or cloud) and an **admin API token**
- the FlagMatrix container, or just its Safe Shim, running next to your app (for server-side SDKs; browser-only apps need no changes)

```sh
npm install --save-dev flagmatrix
npx playwright install chromium     # once, unless you use a remote browser or FLAGMATRIX_CHROMIUM_PATH
npx flagmatrix doctor
```

## Quick start

```sh
export FLAGSMITH_API_URL=http://localhost:8000/api/v1
export FLAGSMITH_ADMIN_TOKEN=...            # or FLAGSMITH_ADMIN_TOKEN_FILE=/run/secrets/flagsmith_admin_token

npx flagmatrix init --app-url http://localhost:3000 --project "Acme Shop" --environment Development --mobile
npx flagmatrix plan                          # which versions will be tested
npx flagmatrix check                         # run them (needs the Safe Shim on :4001)
```

`init` reads your real segments, multivariate flags and running experiments, derives users that land in each segment, and writes `matrix.json` (user types and flags come with plain-English descriptions). Add your own click-through steps under `flows` in that file, or in `flagmatrix.yml`.

## Commands

| Command | What it does |
| :--- | :--- |
| `flagmatrix init` | Generate `matrix.json` from Flagsmith. `--app <id>` takes everything from `flagmatrix.yml`. |
| `flagmatrix plan` | Print the versions (tiles) a matrix will test. Nothing is run. |
| `flagmatrix check` | Run a flow on every version. Writes `flagmatrix-report.html` (screenshots inline). |
| `flagmatrix doctor` | Checklist: config, Flagsmith + token, each app's environment, shim health, browser. |

Every command has `--help`; `flagmatrix --version` prints the version. **`--json` prints one JSON document on stdout and nothing else** (diagnostics go to stderr), which makes the output safe to pipe into `jq`.

### `check` in CI

Against a running FlagMatrix server (it owns the browsers, the shim connection and the admin credentials):

```sh
npx flagmatrix check --server http://flagmatrix:4000 --app shop --flow checkout
# FLAGMATRIX_STUDIO_TOKEN or --token if the server requires one
```

Or locally with your own browsers:

```sh
npx flagmatrix check --matrix matrix.json --url http://localhost:3000 --shim-url http://localhost:4001
npx flagmatrix check --config flagmatrix.yml --app shop
```

### Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | every version passed and no test data reached your experiment |
| `1` | a version failed, or test data leaked into Flagsmith |
| `2` | usage or configuration error (bad flag, invalid `flagmatrix.yml`, unknown app) |
| `3` | infrastructure error: Flagsmith, the Safe Shim, the FlagMatrix server or the browser is unreachable |

## Configuration

Precedence: **flag > environment variable > `flagmatrix.yml` > default.** The file is looked up at `--config`, `$FLAGMATRIX_CONFIG`, `/config/flagmatrix.yml`, then `./flagmatrix.yml`; it is optional. `${VAR}` and `${VAR:-default}` are replaced in string values. Invalid files fail with every problem listed, e.g. `flagmatrix.yml: apps[0].url: must be a URL (got "shop:3000")`. See [`examples/flagmatrix.yml`](https://github.com/saadsurve1702/flagmatrix/blob/main/flagmatrix/examples/flagmatrix.yml).

| Variable | Default | Meaning |
| :--- | :--- | :--- |
| `FLAGSMITH_API_URL` | `http://localhost:8000/api/v1` | Flagsmith API; also the admin API unless overridden |
| `FLAGSMITH_ADMIN_API_URL` | = `FLAGSMITH_API_URL` | Admin API base |
| `FLAGSMITH_ADMIN_TOKEN` / `FLAGSMITH_ADMIN_TOKEN_FILE` | | Admin credential. A file holds the bare token, or `NAME=value` lines (the first name ending in `TOKEN` is used) |
| `FLAGSMITH_ADMIN_AUTH_SCHEME` | auto | `Token` (user tokens) or `Api-Key` (Organisation API keys). Auto: a key containing `.` is an API key; a 401 is retried once with the other scheme |
| `FLAGSMITH_ENVIRONMENT_KEY` | | Environment to verify against (overrides the matrix's key) |
| `FLAGSMITH_BROWSER_API_URL` | `http://localhost:8000/api/v1` | Flagsmith URL as your app's *browser* code sees it |
| `FLAGMATRIX_SHIM_URL` | `http://localhost:4001` | The Safe Shim |
| `FLAGMATRIX_DATA_DIR` | `./.flagmatrix` | Screenshots from local runs |
| `FLAGMATRIX_MAX_WORKERS` | `4` | Parallel browser contexts |
| `FLAGMATRIX_CHROMIUM_PATH` | Playwright's | Chromium executable |
| `FLAGMATRIX_BROWSER_WS_ENDPOINT` | | Remote Playwright server (`npx playwright run-server`, a cloud device farm, ...) used instead of launching Chromium |
| `FLAGMATRIX_BROWSER_CONNECT_HEADERS` | | JSON object of headers for that connection, so credentials stay in the environment |
| `FLAGMATRIX_STUDIO_TOKEN` | | Token for `check --server` |

## What FlagMatrix does not do

It never writes to your Flagsmith. Preview users are transient identities; events are dropped by the shim; the post-run check reads (and only reads) the admin API.
