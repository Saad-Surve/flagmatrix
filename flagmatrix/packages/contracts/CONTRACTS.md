# FlagMatrix Contracts

`@flagmatrix/contracts` is the single source of truth shared by every package:

| Package | Uses the contracts to… |
| :--- | :--- |
| your app | read the slot cookie on the server and build `fm:<slot>:<user>` identities; follow the test-ID and label conventions |
| `shim/` (Java) | accept a registered `Plan`, map each request to a slot, apply traits + overrides, block events, report `ShimStats` |
| `packages/runner` | library (`@flagmatrix/runner`): `RunnerEngine` parses `matrix.json`, builds the `Plan`, registers it with the shim, runs flows in a local or remote browser, emits `RunEvent`s, returns a `RunReport`; also `loadConfig`, `FlagsmithAdmin`, `generateMatrix`, `RunHistory` |
| `packages/studio` | the FlagMatrix server: Studio UI and REST API, running the runner in-process; renders tiles from `RunEvent`s and `RunReport` |
| `packages/cli` | the `flagmatrix` npm package (`init`, `plan`, `check`, `doctor`): runs the engine headless or calls a server, writes the HTML report, exits 0/1/2/3 (`exitCodeFor(report)` decides 0 vs 1) |

Schemas are [zod](https://zod.dev) v4. Every TypeScript type is inferred from its schema, so validation and types can't drift.

**Changing a contract:** both devs agree first, then change the schema, the example, this file, and the tests in one commit.

---

## 1. The forcing model

A tile is **a persona (real traits) + forced flag values**.

- **Persona → real segments.** The persona's traits go to Flagsmith on a *transient* identity. Flagsmith evaluates segment rules for real, so segment-driven flags such as `loyalty_upsell_bar` come out exactly as they would in production. This is how a bug that only appears for one segment and one variant shows up.
- **Flag dimensions → forced.** For each flag dimension, the shim overwrites that feature's `enabled`/`value` in Flagsmith's response and strips `metadata.experiment`, so a forced variant never counts as an experiment exposure.
- **Everything else → untouched.** Features not named in any dimension come straight from Flagsmith.

---

## 2. `matrix.json` (`Matrix`)

Written by the user. Examples: [`examples/checkout.matrix.json`](../../examples/checkout.matrix.json), [`examples/billing.matrix.json`](../../examples/billing.matrix.json).

| Field | Type | Notes |
| :--- | :--- | :--- |
| `version` | `1` | |
| `name` | string | Shown in the Studio and report. |
| `app.baseUrl` | URL | Where the runner's browsers load the app. |
| `flagsmith.apiUrl` | URL | The Flagsmith API URL **as the app's browser code sees it**, e.g. `http://localhost:8000/api/v1`. Inside a tile the runner reroutes every request to this origin+path to the shim (adding the slot header). The shim's own upstream is its `FLAGSMITH_API_URL` env var. |
| `flagsmith.environmentKey` | string | Client-side key (public by design). |
| `dimensions` | `Dimension[]` (≥1) | At most **one** `persona` dimension. Any number of `flag` dimensions. |
| `viewport` | `Viewport` | Used by every planned tile. Default: Desktop 1280×800. |
| `extraTiles` | `ExtraTile[]` | Extra tiles outside the grid, e.g. one mobile tile. Default `[]`. |
| `flows` | `Flow[]` (≥1) | Click-through scripts replayed on every tile. |
| `strategy` | `{ mode, exhaustiveMax }` | `auto` (default) = every combination up to `exhaustiveMax` (default 6), else pairwise. |
| `assertions` | `{ failOnHttp5xx, failOnConsoleError, stepTimeoutMs }` | Defaults `true`, `false`, `5000`. |

Validation also rejects: duplicate dimension ids, duplicate value ids within a dimension, the same Flagsmith feature in two dimensions, and `extraTiles.picks` that name an unknown dimension or value.

### Dimensions

```jsonc
// persona: traits sent to Flagsmith
{ "id": "persona", "kind": "persona", "label": "User type",
  "values": [ { "id": "free_metro", "label": "Free Metro",
                "traits": { "plan": "free", "city_tier": "metro", "beta_opt_in": false } } ] }

// flag: forced feature state
{ "id": "checkout_flow", "kind": "flag", "label": "Checkout", "feature": "checkout_flow",
  "values": [ { "id": "classic", "label": "Classic", "enabled": true, "value": "classic", "control": true } ] }
```

- `id` fields: lowercase letters, digits, `_`, `-`.
- Trait values: string, number or boolean.
- Flag `value`: string, number, boolean or `null`. **JSON remote config is passed as a JSON string**, exactly as Flagsmith stores it:
  `"value": "{\"etaMins\":18,\"fee\":29,\"label\":\"Express\"}"`. Omit `value` to keep Flagsmith's value and force only `enabled`.
- `control: true` marks the value used in the all-control baseline tile.

### Extra tiles

```json
{ "viewport": { "id": "mobile", "label": "Mobile", "width": 390, "height": 844, "isMobile": true },
  "picks": { "persona": "free_metro", "checkout_flow": "express_sheet" } }
```

`picks` is either `"baseline"` (the all-control tile) or a map of dimension id → value id. Extra tiles are never counted in the exhaustive/pairwise maths. Dimensions missing from `picks` use the baseline value. `flagmatrix init --flows-from` remaps copied tiles: ids by exact/unique-prefix match, persona picks by traits (the generated persona whose segment the old persona's traits satisfy), and only the picks that cannot be mapped are dropped; the tile itself is kept.

### Flows and steps

Targets are tried in this order: `{ "testId": "…" }` (`data-testid`), then `{ "id": "…" }`, then `{ "css": "…" }`.

| `action` | Fields | Fails with |
| :--- | :--- | :--- |
| `goto` | `path` | `navigation`, `http_5xx` |
| `click` | `target`, `label?` | `obstructed`, `not_found`, `not_visible`, `disabled`, `timeout` |
| `fill` | `target`, `text`, `label?` | same as `click` |
| `expectVisible` | `target`, `label?` | `not_found`, `not_visible`, `timeout` |
| `expectText` | `target`, `text`, `label?` | `text_mismatch`, `timeout` |

`label` is the human name used in captions ("Place Order").

---

## 3. `Plan` and `Slot`

Produced by the planner from a `Matrix`. The runner `PUT`s it to the shim before a run.

**`Plan`**: `runId`, `matrixName`, `strategy` (`exhaustive` | `pairwise`), `totalCombinations` (size of the full space before reduction), `slots` (≥1, unique ids).

**`Slot`** (one tile):

| Field | Type | Notes |
| :--- | :--- | :--- |
| `id` | `slot_<n>` | Also embedded in identities and sent in the slot header. |
| `label` | string | "Free Metro · Express Sheet" |
| `picks` | `{ dimensionId: valueId }` | |
| `traits` | `{ trait: value }` | From the persona pick; `{}` if no persona dimension. |
| `flagOverrides` | `{ feature: { enabled, value? } }` | Applied by the shim. |
| `viewport` | `Viewport` | Inlined so the runner needs nothing else. |
| `baseline` | boolean | The all-control tile. |
| `extra` | boolean | Came from `extraTiles`. |

---

## 4. Slot protocol (runner ↔ shim ↔ app)

```
before a run   runner ── PUT /__flagmatrix/plan  (Plan) ─────────────────────▶ shim  (replaces plan, resets stats)
client-side    browser ── header x-flagmatrix-slot: slot_3 ─────────────────▶ shim ─▶ Flagsmith
                          (added by context.route(), shim origin only)
server-side    browser ── cookie fm_slot=slot_3 ─▶ your server
                          your server ── identity "fm:slot_3:<user>" ──────▶ shim ─▶ Flagsmith
during/after   anyone  ── GET /__flagmatrix/stats ──────────────────────────▶ shim  (ShimStats)
```

| Constant | Value | Who uses it |
| :--- | :--- | :--- |
| `SHIM_URL_ENV` / `SHIM_URL_FLAG` | `FLAGMATRIX_SHIM_URL` / `--shim-url` | Runner, CLI and server find the shim with `resolveShimUrl(flag)`: flag, then env, then `DEFAULT_SHIM_URL`. |
| `DEFAULT_SHIM_URL` | `http://localhost:4001` | The server owns `:4000`. |
| `SLOT_HEADER` | `x-flagmatrix-slot` | Runner adds it **only to requests for the shim's origin**, via `context.route()`. |
| `SLOT_COOKIE` | `fm_slot` | Runner sets it in each context; your server reads it. |
| `CORS_ALLOW_HEADERS` | `content-type, x-environment-key, x-flagmatrix-slot` | Minimum the shim allows in preflights. |
| `SHIM_PLAN_PATH` | `/__flagmatrix/plan` | `PUT` a `Plan` to register; `GET` the active plan; `DELETE` to clear. |
| `SHIM_STATS_PATH` | `/__flagmatrix/stats` | `GET` → `ShimStats`. |
| `SHIM_HEALTH_PATH` | `/__flagmatrix/health` | Shim liveness only, does not call Flagsmith. |
| `UNKNOWN_SLOT_STATUS` | `409` | See fail-closed below. |
| `EVENT_PATH_PATTERNS` | `/v1/events`, `/analytics/flags/` | `isEventRequestPath()`, used by the shim and the runner. |

> **Why not `extraHTTPHeaders`?** It attaches the header to *every* request in the context, including third-party fonts and CDNs, whose CORS preflights then fail. `context.route()` scoped to the shim origin adds it only where it's understood.

### One active plan
The shim holds exactly **one** plan. `PUT /__flagmatrix/plan` replaces the previous plan and **resets `ShimStats` to zero** for the new `runId`. The runner's single-flight queue keeps runs from overlapping, including between the Studio and the CLI.

### CORS
The app and the shim (for example `:3000` and `:4001`) are different origins, and the Flagsmith JS SDK already sends a custom `X-Environment-Key` header, so the browser preflights shim requests anyway. The shim answers `OPTIONS` with:
- `Access-Control-Allow-Origin`: the request's `Origin`
- `Access-Control-Allow-Headers`: the request's `Access-Control-Request-Headers` (at minimum `CORS_ALLOW_HEADERS`)
- `Access-Control-Allow-Methods: GET, POST, OPTIONS`

### What the shim does with a slot request
1. **Find the slot** in the active plan (from `SLOT_HEADER` or an `fm:<slot>:<id>` identifier). If it isn't there, fail closed (below).
2. **Always call upstream `POST /api/v1/identities/`**, whatever the incoming request was:
   ```json
   { "identifier": "fm:<slot>:<uuid>", "transient": true,
     "traits": [ { "trait_key": "plan", "trait_value": "free" }, … ] }
   ```
   Traits are `mergeTraits(appTraits, slot.traits)`: the app's own traits, overlaid by the persona traits. **The slot wins on conflicts.**
   | Incoming request | Why it must be translated | Response returned to the caller |
   | :--- | :--- | :--- |
   | `GET /identities/?identifier=…` | GET takes no traits, so segments would never fire. | `{ flags, traits }` (same shape as GET) |
   | `POST /identities/` | Needs the transient flag, synthetic identifier and merged traits. | `{ flags, traits }` |
   | `GET /flags/` (no identity) | Environment flags ignore segments entirely. | **just the `flags` array**, matching what `/flags/` returns |
3. **Apply `flagOverrides`** to the returned flags and strip `metadata.experiment` from overridden features.
4. **Drop event/analytics requests** (`isEventRequestPath`) and count them as `eventBatchesBlocked`.

Requests **without** a slot pass through to Flagsmith unchanged, so the app keeps working outside a matrix run.

### Fail closed
A request that names a slot (header, or an `fm:<slot>:<id>` identifier) **not in the active plan** is rejected with `409` and is **never forwarded** to Flagsmith. Preview traffic must not reach real Flagsmith un-quarantined.

### Stray events (defence in depth)
Some SDK setups send events to a separate host (e.g. `events.api.flagsmith.com`), which the shim would never see. The runner routes every browser request matching `EVENT_PATH_PATTERNS` **on any other origin to the shim** (same path, plus `SLOT_HEADER`). That way they're counted in `eventBatchesBlocked`. Dropping them in the browser would hide them and leave the counter at 0.

### Server-side rendering
```ts
import { SLOT_COOKIE, encodePreviewIdentity } from "@flagmatrix/contracts";

const slot = cookies().get(SLOT_COOKIE)?.value;           // e.g. "slot_3"
const identifier = slot ? encodePreviewIdentity(slot, userId) : userId;
// FLAGSMITH_API_URL points at the shim; fetch with cache: "no-store" for preview requests.
const flags = await flagsmith.getIdentityFlags(identifier, traits);
```
Your app does not need to know the persona traits: the shim replaces them with the slot's traits.

### Identity helpers
`encodePreviewIdentity("slot_3", "user42")` → `"fm:slot_3:user42"`, `decodePreviewIdentity(id)` → `{ slotId, userId } | null`, `isPreviewIdentity(id)`.

---

## 5. Results

### `SlotResult` (per slot, per flow)
`slotId`, `flowId`, `status` (`queued` | `running` | `passed` | `failed` | `error`), `startedAt?`, `durationMs?`, `steps: StepResult[]`, `failure?`, `finalScreenshot?` (tile image), `quarantine` (shim counts for this slot).

**`StepResult`**: `index`, `action`, `label?`, `status` (`passed` | `failed` | `skipped`), `durationMs`, `screenshot?`.

**Screenshots are files, never base64** in events or reports. The runner writes a JPEG (quality 75) after every step and refers to it by `artifactPath(runId, slotId, stepIndex)`, e.g. `/artifacts/r1/slot_3/2.jpg`. The server serves the artifacts directory at `/artifacts`. Only the CLI's standalone HTML report inlines images, so it works as a single file.

**`Failure`**: `kind`, `caption` (plain English, shown on the red tile), `detail?`, `stepIndex?`, `selector?`, `interceptedBy?` (readable name of the covering element).

Failure kinds: `obstructed`, `not_found`, `not_visible`, `disabled`, `text_mismatch`, `timeout`, `http_5xx`, `console_error`, `navigation`, `internal` (a runner bug, not an app bug).

### Quarantine: shim counts vs. verification
- **`QuarantineStats`** is what the **shim saw**: `eventBatchesBlocked`, `identitiesForcedTransient`, `writesForwarded` (must be 0). The shim can't see traffic that went around it, so this alone isn't proof.
- **`Verification`** is checked **against real Flagsmith after the run** through the admin API: `previewIdentitiesStored` (`GET /environments/<key>/identities/?q=fm:`, identities starting with `fm:`, must be 0) and `experimentEventsDelta` (the change in the Experimentation warehouse connection's `total_events_received` between just before and ~1.5 s after the run, must be 0). The admin API is `engine.run(matrix, { environmentKey, admin: { apiUrl, token } })`, so one engine serves several apps; per-run values win, then the environment: `FLAGSMITH_ADMIN_API_URL` (else `FLAGSMITH_API_URL`) with `FLAGSMITH_ADMIN_TOKEN` or `FLAGSMITH_ADMIN_TOKEN_FILE` (a bare token, or `NAME=value` lines where the first name ending in `TOKEN` is used). The credential is a user token (`Authorization: Token <t>`) or an Organisation API key (`Authorization: Api-Key <k>`); the scheme is auto-detected (a key containing `.` is an API key, and a 401 is retried once with the other scheme) unless `FLAGSMITH_ADMIN_AUTH_SCHEME` / `flagsmith.adminAuthScheme` forces `Token` or `Api-Key`. **Environment-key resolution** (verification and experiment lookup alike), first match wins: the run's `environmentKey` option; then the matrix's `flagsmith.environmentKey` when it is not blank or a placeholder (`<...>`, `REPLACE_ME`, `CHANGE_ME`, `YOUR_...`); then `FLAGSMITH_ENVIRONMENT_KEY`. This is what backs the **"0 QA writes"** badge. The delta counts *all* events in the window, so real user traffic during a run would show up as a false alarm, never as a false pass.
- **`ShimStats`** (`GET /__flagmatrix/stats`): `runId` (of the active plan, or `null`), `total`, `perSlot` (attributed via the slot header or identity), `unknownSlotRejected`, `planRegisteredAt`. It resets to zero on every plan registration, so running twice never shows cumulative counts.

### `RunReport`
**One run = one flow** across every slot. `runId`, `flowId`, `startedAt`, `finishedAt?`, `plan`, `results`, `quarantine` (run totals), `verification?` (absent if no admin credentials), `summary { passed, failed, errored }`.

- `experimentImpacts?: ExperimentImpact[]` — **Experiment integrity.** A failed tile whose forced flag value is a variant of a *running* Flagsmith experiment means real users in that variant can't complete the flow, so the experiment's metrics will under-count it. The runner reads running experiments from the admin API (`GET /environments/<key>/experiments/`, plus `/<id>/` for traffic allocations); it is omitted when there are no admin credentials, the lookup fails, or nothing is affected. One impact per (experiment, variant): `experimentId`, `experimentName`, `featureName`, `status`, `variant` (flag value), `variantLabel`, `variantWeight?` (% of experiment traffic), `affectedPersonas`, `affectedSlotIds`, `metricNames`, `severity` (`invalidates` when the failure kind blocks the flow: `obstructed`, `not_found`, `disabled`, `not_visible`, `timeout`, `http_5xx`, `navigation`; otherwise `degrades`), and a plain-English `message`. Optional, so old reports still parse.
- `isExperimentSafe(report)`: no writes forwarded, and if verified, nothing stored.
- `exitCodeFor(report)`: `0` only if nothing failed or errored **and** the run is experiment-safe; otherwise `1`.

---

## 6. Live events (runner → Studio, WebSocket)

One JSON message per event. Tiles update from **screenshots taken after each step** (artifact URLs, not image data); there's no live screencast in v1. A `runId` is one flow across every slot, so the Studio keys tiles by `slotId` alone.

| `type` | Payload |
| :--- | :--- |
| `run_queued` | `runId`, `position` (single-flight queue) |
| `run_started` | `runId`, `plan`, `flowId` |
| `slot_status` | `runId`, `slotId`, `status` |
| `slot_step` | `runId`, `slotId`, `step` |
| `slot_failed` | `runId`, `slotId`, `failure` |
| `quarantine` | `runId`, `total`, `perSlot` |
| `run_finished` | `runId`, `report` |

The server itself also emits `{ "type": "flagsmith_change", "at", "summary", "apps": [appId] }` over the same socket when a Flagsmith webhook arrives and a re-run is about to start (it is not a runner event).

### Apps and the server API

The FlagMatrix server (Studio UI, REST API, WebSocket and runner in one process on `:4000`) knows apps from two places:

- **`flagmatrix.yml`**: `apps[]` entries (`id`, `url`, `publicUrl`, `flagsmith.*`, `matrix`, `generate`, `flows`). Read-only in the server: edits return `409 read_only`.
- **The data directory** (`FLAGMATRIX_DATA_DIR`): apps created in the Studio (`apps.json`), their matrices (`matrices/<id>.json`), run history (`runs/<appId>/<runId>.json`) and screenshots (`artifacts/`, served at `/artifacts`).

Per app, `url` is the app as the **runner's browsers** reach it and `publicUrl` is the "open app" link for humans. The server sets `matrix.app.baseUrl` and `matrix.flagsmith.environmentKey` from the app before handing the matrix to the runner. A Flagsmith webhook (`POST /api/flagsmith-webhook`, HMAC-signed) re-runs the app whose environment matches the payload.

Main endpoints: `GET /health`, `GET /api/setup`, `GET|POST /api/apps`, `GET|PUT|DELETE /api/apps/:id`, `POST /api/apps/:id/matrix/generate`, `PUT /api/apps/:id/matrix`, `POST|GET /api/apps/:id/runs`, `GET /api/apps/:id/runs/:runId`, `POST /api/run` (`{ "app": "<id>", "flowId"?: "<id>" }`, returns `{ report }`; `409 busy` while another run is in progress), `GET /api/state`, WebSocket `/ws`. The full list and configuration (`flagmatrix.yml`, environment variables, data layout) are in [`docs/configuration.md`](../../docs/configuration.md); the design is in [`docs/design/product-v2.md`](../../docs/design/product-v2.md).

---

## 7. App conventions (any app under test)

1. **Same test IDs in every variant.** Every variant of a screen must use `data-testid="place-order"` for the same action, or one flow can't replay across them. Pick stable IDs for each flow step (for example `add-to-cart`, `open-checkout`, `place-order`, `order-confirmed`).
2. **Readable names for captions.** The runner names an element, including one that covers a button, by trying in order: `aria-label`, then `data-fm-label`, then the `data-testid` turned into words (`loyalty-upsell-bar` → "Loyalty upsell bar"). Give anything that can overlap content a good `aria-label` or `data-fm-label`.
3. **Point every Flagsmith SDK at the shim, including events.** Set the client and server API URL (`FLAGSMITH_API_URL`) **and** any separate events or analytics URL the SDK supports to the shim (`FLAGMATRIX_SHIM_URL` + `/api/v1/`). The runner's stray-event routing is a backstop, not the plan. Use remote evaluation only; `enableLocalEvaluation` is out of scope for v1.
4. **No caching on preview requests** (`cache: "no-store"` in Next.js).
