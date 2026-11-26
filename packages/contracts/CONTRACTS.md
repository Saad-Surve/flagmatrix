# FlagMatrix Contracts

`@flagmatrix/contracts` is the single source of truth shared by every package:

| Package | Uses the contracts to… |
| :--- | :--- |
| `apps/crave` | read the slot cookie on the server and build `fm:<slot>:<user>` identities; follow the test-ID and label conventions |
| `packages/shim` | accept a registered `Plan`, map each request to a slot, apply traits + overrides, block events, report `ShimStats` |
| `packages/runner` | parse `matrix.json`, build the `Plan`, register it with the shim, run flows, emit `RunEvent`s, write `RunReport` |
| `packages/studio` | render tiles from `RunEvent`s and `RunReport` |
| `packages/cli` | run the runner headless, write the HTML report, exit with `exitCodeFor(report)` |

Schemas are [zod](https://zod.dev) v4. Every TypeScript type is inferred from its schema, so validation and types can't drift.

**Changing a contract:** both devs agree first, then change the schema, the example, this file, and the tests in one commit.

---

## 1. The forcing model

A tile is **a persona (real traits) + forced flag values**.

- **Persona → real segments.** The persona's traits go to Flagsmith on a *transient* identity. Flagsmith evaluates segment rules for real, so segment-driven flags such as `loyalty_upsell_bar` come out exactly as they would in production. This is where the demo bug comes from.
- **Flag dimensions → forced.** For each flag dimension, the shim overwrites that feature's `enabled`/`value` in Flagsmith's response and strips `metadata.experiment`, so a forced variant never counts as an experiment exposure.
- **Everything else → untouched.** Features not named in any dimension come straight from Flagsmith.

---

## 2. `matrix.json` (`Matrix`)

Written by the user. Example: [`examples/crave.matrix.json`](examples/crave.matrix.json).

| Field | Type | Notes |
| :--- | :--- | :--- |
| `version` | `1` | |
| `name` | string | Shown in the Studio and report. |
| `app.baseUrl` | URL | Where the runner's browsers load the app. |
| `flagsmith.apiUrl` | URL | Real Flagsmith API the shim forwards to, e.g. `http://flagsmith:8000/api/v1`. |
| `flagsmith.environmentKey` | string | Client-side key (public by design). The seeder writes it. |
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

`picks` is either `"baseline"` (the all-control tile) or a map of dimension id → value id. Extra tiles are never counted in the exhaustive/pairwise maths.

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
before a run   runner ── PUT /__flagmatrix/plan  (Plan) ─────────────────────▶ shim
client-side    browser ── header x-flagmatrix-slot: slot_3 ─────────────────▶ shim ─▶ Flagsmith
server-side    browser ── cookie fm_slot=slot_3 ─▶ Crave server
                          Crave server ── identity "fm:slot_3:<user>" ──────▶ shim ─▶ Flagsmith
during/after   anyone  ── GET /__flagmatrix/stats ──────────────────────────▶ shim  (ShimStats)
```

| Constant | Value | Who uses it |
| :--- | :--- | :--- |
| `SLOT_HEADER` | `x-flagmatrix-slot` | Runner sets it on every request from a slot's `BrowserContext` (`extraHTTPHeaders`). |
| `SLOT_COOKIE` | `fm_slot` | Runner sets it in each context; Crave's server reads it. |
| `SHIM_PLAN_PATH` | `/__flagmatrix/plan` | `PUT` a `Plan` to register; `DELETE` to clear. |
| `SHIM_STATS_PATH` | `/__flagmatrix/stats` | `GET` → `ShimStats`. |
| `SHIM_HEALTH_PATH` | `/__flagmatrix/health` | Shim liveness only, does not call Flagsmith. |
| `UNKNOWN_SLOT_STATUS` | `409` | See fail-closed below. |

### What the shim does with a slot request
1. Find the slot in the registered plan.
2. Send the slot's `traits` to Flagsmith on a **transient** identity (`transient: true`), with a synthetic identifier.
3. Apply `flagOverrides` to the response and strip `metadata.experiment` from overridden features.
4. Drop event/analytics requests (`…/v1/events`, `…/analytics/flags/`) and count them.

### Fail closed
A request that names a slot (header, or an `fm:<slot>:<id>` identifier) **for which no plan is registered** is rejected with `409` and is **never forwarded** to Flagsmith. Preview traffic must not reach real Flagsmith un-quarantined.

### Server-side rendering in Crave
```ts
import { SLOT_COOKIE, encodePreviewIdentity } from "@flagmatrix/contracts";

const slot = cookies().get(SLOT_COOKIE)?.value;           // e.g. "slot_3"
const identifier = slot ? encodePreviewIdentity(slot, userId) : userId;
// FLAGSMITH_API_URL points at the shim; fetch with cache: "no-store" for preview requests.
const flags = await flagsmith.getIdentityFlags(identifier, traits);
```
Crave doesn't need to know the persona traits: the shim replaces them with the slot's traits.

### Identity helpers
`encodePreviewIdentity("slot_3", "user42")` → `"fm:slot_3:user42"`, `decodePreviewIdentity(id)` → `{ slotId, userId } | null`, `isPreviewIdentity(id)`.

---

## 5. Results

### `SlotResult` (per slot, per flow)
`slotId`, `flowId`, `status` (`queued` | `running` | `passed` | `failed` | `error`), `startedAt?`, `durationMs?`, `steps: StepResult[]`, `failure?`, `finalScreenshot?` (tile image), `quarantine` (shim counts for this slot).

**`StepResult`**: `index`, `action`, `label?`, `status` (`passed` | `failed` | `skipped`), `durationMs`, `screenshot?`.

**`Failure`**: `kind`, `caption` (plain English, shown on the red tile), `detail?`, `stepIndex?`, `selector?`, `interceptedBy?` (readable name of the covering element).

Failure kinds: `obstructed`, `not_found`, `not_visible`, `disabled`, `text_mismatch`, `timeout`, `http_5xx`, `console_error`, `navigation`, `internal` (a runner bug, not an app bug).

### Quarantine: shim counts vs. verification
- **`QuarantineStats`** is what the **shim saw**: `eventBatchesBlocked`, `identitiesForcedTransient`, `writesForwarded` (must be 0). The shim can't see traffic that went around it, so this alone isn't proof.
- **`Verification`** is checked **against real Flagsmith after the run** through the admin API: `previewIdentitiesStored` (identities starting with `fm:`, must be 0) and `experimentEventsDelta` (must be 0). This is what backs the **"0 QA writes"** badge.
- **`ShimStats`** (`GET /__flagmatrix/stats`): `total`, `perSlot` (attributed via the slot header or identity), `unknownSlotRejected`, `planRegisteredAt`.

### `RunReport`
`runId`, `startedAt`, `finishedAt?`, `plan`, `results`, `quarantine` (run totals), `verification?` (absent if no admin credentials), `summary { passed, failed, errored }`.

- `isExperimentSafe(report)`: no writes forwarded, and if verified, nothing stored.
- `exitCodeFor(report)`: `0` only if nothing failed or errored **and** the run is experiment-safe; otherwise `1`.

---

## 6. Live events (runner → Studio, WebSocket)

One JSON message per event. Tiles update from **screenshots taken after each step**; there's no live screencast in v1.

| `type` | Payload |
| :--- | :--- |
| `run_queued` | `runId`, `position` (single-flight queue) |
| `run_started` | `runId`, `plan`, `flowId` |
| `slot_status` | `runId`, `slotId`, `status` |
| `slot_step` | `runId`, `slotId`, `step` |
| `slot_failed` | `runId`, `slotId`, `failure` |
| `quarantine` | `runId`, `total`, `perSlot` |
| `run_finished` | `runId`, `report` |

---

## 7. App conventions (Crave, and any app under test)

1. **Same test IDs in every variant.** Classic, Express Sheet and Split Pay must all use `data-testid="place-order"` for the same action, or one flow can't replay across them. Crave's contract IDs: `add-to-cart-0`, `open-checkout`, `place-order`, `order-confirmed`.
2. **Readable names for captions.** The runner names an element, including one that covers a button, by trying in order: `aria-label`, then `data-fm-label`, then the `data-testid` turned into words (`loyalty-upsell-bar` → "Loyalty upsell bar"). Give anything that can overlap content a good `aria-label` or `data-fm-label`.
3. **Point every Flagsmith SDK at the shim** (client and server `FLAGSMITH_API_URL`). Use remote evaluation only; `enableLocalEvaluation` is out of scope for v1.
4. **No caching on preview requests** (`cache: "no-store"` in Next.js).
