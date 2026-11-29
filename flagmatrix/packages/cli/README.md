# flagmatrix

**Find the bugs hiding between your feature flags.**

[![npm](https://img.shields.io/npm/v/flagmatrix?logo=npm&color=cb3837)](https://www.npmjs.com/package/flagmatrix)
[![Docker pulls](https://img.shields.io/docker/pulls/saadsurve1702/flagmatrix?logo=docker&logoColor=white)](https://hub.docker.com/r/saadsurve1702/flagmatrix)
[![License: MIT](https://img.shields.io/npm/l/flagmatrix?color=blue)](https://github.com/Saad-Surve/flagmatrix/blob/main/LICENSE)
[![Live demo](https://img.shields.io/badge/live_demo-flagmatrix.duckdns.org-1d4ed8)](https://flagmatrix.duckdns.org)

## What is this?

If your app uses feature flags, you don't ship one app. Two on/off flags already make four versions, and every customer segment and A/B test multiplies that. Nobody clicks through them all, so bugs slip through where two flags meet: a banner that only free users see covering a button that only one checkout variant has.

FlagMatrix reads your flags, segments and experiments from [Flagsmith](https://flagsmith.com), opens **every version of your app in a real browser**, clicks through your key flow (for example *add to cart → checkout → place order*) and tells you, in one plain sentence, which versions break and why. It does this **without polluting your A/B test data**, and afterwards asks Flagsmith to prove that nothing was recorded.

**See it working:** the [live demo](https://flagmatrix.duckdns.org) runs 13 versions of a sample shop and finds both planted bugs in about ten seconds.

## This package

This is the command-line tool, for engineers and CI pipelines. Most teams also run the FlagMatrix Docker image (`saadsurve1702/flagmatrix`), which adds a web UI and the Safe Shim; see the [main README](https://github.com/Saad-Surve/flagmatrix#readme).

You need:

- Node.js 22 or newer;
- Flagsmith (self-hosted or cloud) and an **admin API token**;
- the FlagMatrix container, or just its Safe Shim, next to your app if your backend reads flags. Browser-only apps need no code changes.

```sh
npm install --save-dev flagmatrix
npx playwright install chromium     # once, unless you use a remote browser or FLAGMATRIX_CHROMIUM_PATH
npx flagmatrix doctor               # checks your setup and tells you what is missing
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

Precedence: **flag > environment variable > `flagmatrix.yml` > default.** The file is looked up at `--config`, `$FLAGMATRIX_CONFIG`, `/config/flagmatrix.yml`, then `./flagmatrix.yml`; it is optional. `${VAR}` and `${VAR:-default}` are replaced in string values. Invalid files fail with every problem listed, e.g. `flagmatrix.yml: apps[0].url: must be a URL (got "shop:3000")`. See [`examples/flagmatrix.yml`](https://github.com/Saad-Surve/flagmatrix/blob/main/flagmatrix/examples/flagmatrix.yml).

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

It never writes your flags, segments or experiments. The only thing it ever writes to Flagsmith is its own webhook, and only when you turn on automatic re-runs. Preview users are transient identities; events are dropped by the shim; the post-run check reads (and only reads) the admin API.
