# Browser-only apps

If your app evaluates flags in the browser with the Flagsmith JavaScript SDK, you change nothing in the app.

## How it works

For each version, the runner opens an isolated browser context and:

- reroutes every request to `FLAGSMITH_BROWSER_API_URL` (origin and path) to the shim, adding the header `x-flagmatrix-slot`;
- reroutes event and analytics requests (`/v1/events`, `/analytics/flags/`) on any other origin to the shim too, so they are counted and dropped rather than reaching Flagsmith;
- adds the header only on requests to the shim's origin, so third-party fonts and CDNs are not affected.

The shim then evaluates the transient identity with the version's persona traits and forces the flag variants.

## What to set

`FLAGSMITH_BROWSER_API_URL` (or `apps[].flagsmith.browserApiUrl` in `flagmatrix.yml`, or the field in the Studio) must equal the API URL that the app's browser SDK is configured with, exactly:

| Your SDK config | Set browser API URL to |
| :--- | :--- |
| `api: "http://localhost:8000/api/v1/"` | `http://localhost:8000/api/v1` |
| `api: "https://flags.example.com/api/v1/"` | `https://flags.example.com/api/v1` |

If it does not match, requests are not rerouted, tiles show unforced flags, and the run has no protection for that traffic. Verification against Flagsmith will flag stored identities or events.

## Events

Besides the main API URL, some SDK setups send analytics or events elsewhere. FlagMatrix routes any request matching `/v1/events` or `/analytics/flags/` to the shim as a backstop. Still, if your SDK has a separate events URL setting, point it at the shim in preview builds.

## CORS

The app and the shim are different origins and the SDK sends `X-Environment-Key`, so browsers preflight. The shim answers preflights by echoing the request origin and requested headers (at least `content-type, x-environment-key, x-flagmatrix-slot`) and allowing `GET, POST, OPTIONS`. No app configuration needed.

## Writing captions that read well

When a tile fails because one element covers another, FlagMatrix names the covering element. It tries, in order: `aria-label`, `data-fm-label`, then the `data-testid` turned into words (`loyalty-upsell-bar` becomes "Loyalty upsell bar").

- Use the same `data-testid` for the same action in every variant (`place-order` in classic, express and split-pay checkout alike), or one flow cannot replay across versions.
- Give overlays, banners, sheets and modals an `aria-label` or `data-fm-label`.
- Give flow steps a `label` ("Place Order") for the caption.

Result: "Loyalty upsell bar covers Place Order button."

## Limits

- Remote evaluation only. Browser SDKs that use local evaluation or bundled flags are not forced.
- Apps that embed flag values at build time cannot be varied per tile.
