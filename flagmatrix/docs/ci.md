# CI

`flagmatrix check` runs a flow across every version and exits non-zero if a version fails or if test data leaked into Flagsmith.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Every version passed and the run is experiment-safe |
| `1` | A version failed, or Flagsmith reports stored preview identities or experiment events |
| `2` | Usage or configuration error |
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

Other commands: `flagmatrix init`, `plan`, `doctor`. Run `flagmatrix <command> --help` for the options of your installed version; this page lists the ones the spec defines.

| Option | Meaning |
| :--- | :--- |
| `--server <url>` | Studio/server URL (server mode) |
| `--app <id>` | App id from `flagmatrix.yml` or the Studio (server mode) |
| `--flow <id>` | Flow to run; default is the app's first flow |
| `--matrix <file>`, `--url <url>`, `--shim-url <url>` | Local mode inputs |
| `--report <file.html>` | Write the single-file HTML report (screenshots inlined) |
| `--json` | Print the machine-readable report to stdout |

The report is written even when the check fails. In the image the CLI is also at `/usr/local/bin/flagmatrix`; any arguments other than `server` or `shim` go to it.

## GitHub Actions: compose (recommended)

A complete workflow is in [`examples/github-actions.yml`](../examples/github-actions.yml). It starts Flagsmith, your app and FlagMatrix with your compose file, waits for health, runs the check and uploads the report.

Key points:

- The Flagsmith admin token has to exist before FlagMatrix starts. Either seed a token in your Flagsmith bootstrap step, or store it as a repository secret and write it to the secrets file.
- Mount a reports directory: `-v "$PWD/reports:/reports"` so the HTML report survives the container.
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

The `flagmatrix` npm package is not published yet; until it is, run the CLI from this repository (`npm ci && npx flagmatrix ...`) or use the container.

## Notes

- Do not run real user traffic against the same Flagsmith environment during a check. The experiment event delta counts all events in the run window, so real traffic produces a false alarm (exit `1`), never a false pass.
- Runs are single-flight per server. A second `POST /api/run` while one is running returns 409.
- Pin the image tag in CI rather than `latest`.
