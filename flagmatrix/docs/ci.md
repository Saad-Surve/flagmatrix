# CI

`flagmatrix check` runs a flow across every version and exits non-zero if a version fails or if test data leaked into Flagsmith.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Every version passed and the run is experiment-safe |
| `1` | A version failed, or Flagsmith reports stored preview identities or experiment events |
| `2` | Usage or configuration error: bad flags, invalid `flagmatrix.yml`, unknown app, server rejected the token |
| `3` | Infrastructure error: Flagsmith, shim, server or browser unreachable |

Treat `1` as "your app or flags have a problem" and `3` as "the pipeline has a problem".

## Modes

**Server mode** runs the check inside a FlagMatrix container that is already up. The CLI asks the server (`POST /api/run`) to run and waits for the report. The server holds the config, token and browsers.

```sh
docker compose run --rm flagmatrix check --server http://flagmatrix:4000 --app shop --report /reports/report.html
```

**Local mode** runs the engine on the machine that executes the CLI. It needs Playwright browsers, a reachable shim, and Flagsmith credentials.

```sh
npx flagmatrix check --matrix matrices/shop.matrix.json --url http://localhost:3000 \
  --shim-url http://localhost:4001 --report flagmatrix-report.html
```

Server mode with a Studio token: `--token <token>` or `FLAGMATRIX_STUDIO_TOKEN` in the environment.

### `flagmatrix check` options

| Option | Meaning |
| :--- | :--- |
| `--server <url>` | Studio/server URL (server mode). Needs `--app` |
| `--token <token>` | Studio token for `--server` (default `FLAGMATRIX_STUDIO_TOKEN`) |
| `--app <id>` | App id from `flagmatrix.yml` or the Studio (server mode), or from `--config` (local) |
| `--flow <id>` | Flow to run; default is the matrix's first flow |
| `--matrix <file>` | Matrix file, local mode (default `matrix.json`) |
| `--url <url>` | Override where the browsers reach the app |
| `--shim-url <url>` | Safe Shim URL (default `FLAGMATRIX_SHIM_URL` or `http://localhost:4001`) |
| `--report <file>` | HTML report path (default `flagmatrix-report.html`; screenshots inlined) |
| `--json` | Print the result as JSON on stdout and nothing else; the HTML report is still written |
| `--config <file>` | `flagmatrix.yml` (global option) |

Output ends with the pass/fail counts, one `FAIL <version>: <caption>` line per failing tile and either `No test data reached your experiment.` or `TEST DATA LEAKED: ...`.

### Other commands

| Command | Use |
| :--- | :--- |
| `flagmatrix init --config flagmatrix.yml --app <id> [--out matrix.json]` | Generate a matrix from Flagsmith (also `--app-url`, `--environment`, `--project`, `--feature`, `--mobile`, `--flows-from`, `--name`) |
| `flagmatrix plan [--matrix matrix.json]` or `plan --config flagmatrix.yml --app <id>` | List the versions that would run. Runs nothing (`--output <file>`, `--json`) |
| `flagmatrix doctor [--config ...] [--skip-browser]` | Checklist: config, Flagsmith and token, each app's environment, app URL, shim health, browser. Exit `0`, `2` (config) or `3` |

The report is written even when the check fails (with the error, if no run happened). In the image the CLI is also at `/usr/local/bin/flagmatrix`; any arguments other than `server` or `shim` go to it.

## GitHub Actions: compose (recommended)

A complete workflow is in [`examples/github-actions.yml`](../examples/github-actions.yml). It starts Flagsmith, your app and FlagMatrix with your compose file, waits for health, runs the check and uploads the report.

Key points:

- The Flagsmith admin token has to exist before FlagMatrix starts. Either seed a token in your Flagsmith bootstrap step, or store it as a repository secret and write it to the secrets file.
- Mount a reports directory: `-v "$PWD/reports:/reports"` so the HTML report survives the container. The container user is uid 1001, so the directory must be writable by it (or pass `--user root`).
- Use `if: always()` on the upload so a failing check still publishes its report.

## GitHub Actions: `npx` on the runner

```yaml
      - run: docker compose up -d flagsmith app flagmatrix
      - run: npx playwright install --with-deps chromium
      - run: |
          npx flagmatrix check --matrix matrices/shop.matrix.json \
            --url http://localhost:3000 --shim-url http://localhost:4001 \
            --report flagmatrix-report.html
        env:
          FLAGSMITH_API_URL: http://localhost:8000/api/v1
          FLAGSMITH_ADMIN_TOKEN: ${{ secrets.FLAGSMITH_ADMIN_TOKEN }}
```

The CLI is published on npm as [`flagmatrix`](https://www.npmjs.com/package/flagmatrix): `npx flagmatrix@latest check ...` needs no install. The container works too.

## Notes

- Do not run real user traffic against the same Flagsmith environment during a check. The experiment event delta counts all events in the run window, so real traffic produces a false alarm (exit `1`), never a false pass.
- Runs are single-flight per server. A second `POST /api/run` while one is running returns 409.
- Pin the image tag in CI rather than `latest`.
