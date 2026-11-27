# FlagMatrix Studio (`@flagmatrix/studio`)

The FlagMatrix server: the Studio web UI and its HTTP API on port 4000, with the runner engine
(`@flagmatrix/runner`) embedded in the same process. Plain ESM JavaScript, no build step, no UI framework,
no CDN (system fonts only), so it works offline.

For a non-technical reader the Studio walks through: connect Flagsmith, pick project and environment,
app address, flow (step builder or pasted JSON), review the generated versions (flags, segments in plain English,
experiments with traffic split, how many versions run after smart reduction), then run. Results show each version
as a screenshot with a short sentence ("Free-plan customers in metro cities · Express sheet checkout"),
the failure in one sentence with the covering element outlined, what it means for running experiments, and the safety
badge ("No test data reached your experiment"). Slot ids, traits and JSON sit behind "Technical details".

## Layout

- `src/server.js` HTTP API, WebSocket, webhook, static files. `createStudio(options)` is injectable (`config`, `lib`, `engine`, `admin`, `history`, `dataDir`, `studioToken`, `publicUrl`, `webhookSecret`, `debounceMs`).
- `src/core.js` the only module that imports `@flagmatrix/runner` / `@flagmatrix/contracts`.
- `src/store.js` `$FLAGMATRIX_DATA_DIR/apps.json`, `matrices/<id>.json`, `secrets.json`.
- `src/public/` the UI (`describe.js` is shared by server and browser: plain-English tile sentences and flow summaries).
- `src/dev/` fakes, fixture server and screenshot script (dev only).

## Data and configuration

Config comes from the runner's `loadConfig()` (`flagmatrix.yml` + environment, see `docs/design/product-v2.md` section 3).
Apps in `flagmatrix.yml` are read-only in the UI; apps created in the Studio live in `$FLAGMATRIX_DATA_DIR/apps.json`.
Run history is `RunHistory($DATA_DIR/runs)`, screenshots are served from `$DATA_DIR/artifacts` at `/artifacts/...`.
`FLAGMATRIX_STUDIO_TOKEN` protects the UI, API and socket (Basic auth with any user and the token as password, or
`Authorization: Bearer`); the Flagsmith webhook is exempt and uses its HMAC signature. `FLAGMATRIX_PUBLIC_URL` enables
registering the live re-run webhook.

## Endpoints

All JSON; errors are `{ "error": "<code>", "message": "<plain English>" }`.

| | |
| :-- | :-- |
| `GET /health` | liveness and shim reachability |
| `GET /api/setup` | Flagsmith status (`ok`, `unreachable`, `unauthorized`, `missing_token`), shim, apps |
| `GET /api/flagsmith/projects`, `GET /api/flagsmith/projects/:id/environments` | pickers |
| `GET/POST /api/apps`, `PUT/DELETE /api/apps/:id` | apps (yml apps answer 409 `read_only`) |
| `GET /api/apps/:id` | app, `catalog`, `matrix`, `matrixSummary`, `flows`, `plan` (tiles in plain English), `webhook` |
| `POST /api/apps/:id/matrix/generate`, `PUT /api/apps/:id/matrix` | generate from Flagsmith / save an edited matrix |
| `POST /api/apps/:id/runs` | `{flowId?, strategy?, mobile?}` returns `202 {runId}`; `409 busy` if a run is active |
| `GET /api/apps/:id/runs`, `GET /api/apps/:id/runs/:runId` | history, full report plus tile sentences |
| `POST /api/run` | CI: `{app, flowId?}` waits and returns `{report}` |
| `GET /api/state`, `GET /api/webhook-status` | engine and live re-run state |
| `POST /api/flagsmith-webhook` | Flagsmith webhook: debounced re-run of the matching app |
| `POST /api/apps/:id/webhook` | register the webhook in Flagsmith (needs `FLAGMATRIX_PUBLIC_URL`). Idempotent: updates the environment's existing webhook for the same URL (new secret kept locally) or creates it. `GET /api/apps/:id` reports `webhook.registered` from what Flagsmith says (cached 30 s) and adopts the secret of an existing webhook when this FlagMatrix lost its own |
| `WS /ws` | RunEvents (each with `appId`; `run_started` also carries `tiles`), `run_failed`, `flagsmith_change` |

## Tests

`npm test --workspace @flagmatrix/studio` (or `node --test packages/studio/src/*.test.js`). They use a fake Flagsmith
admin server and a fake engine, and need neither a built runner nor a browser.

## Dev fixture and screenshots

```
node packages/studio/src/dev/fixture-server.mjs --scenario app --port 4010
node packages/studio/src/dev/screenshots.mjs [desktop|mobile]
```

Scenarios: `app` (default), `fresh` (no token), `unreachable`, `unauthorized`, `connected` (no apps yet).
`screenshots.mjs` writes PNGs at 1440x900 and 390x844 to `screenshots/` using Chromium from
`FLAGMATRIX_CHROMIUM_PATH` (default `/opt/pw-browsers/chromium`).

## Failure highlight

The drawer outlines the covering element when the report's `failure.box` (`{x, y, width, height}` in viewport
pixels of the tile's viewport) is present; without it, it shows the screenshot and names the covering element.
