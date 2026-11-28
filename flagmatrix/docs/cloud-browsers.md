# Mobile tiles and remote browsers

## Mobile tiles

A matrix can include tiles with a mobile viewport (390×844, touch, mobile user agent). In generated matrices, set `generate.mobile: true` (or tick "mobile" in the Studio) and FlagMatrix adds one mobile tile for the riskiest combination. Mobile tiles sit outside the grid maths: they never change how many desktop combinations are run.

These are emulated viewports in Chromium, not real devices.

## Connecting to a remote Playwright browser

By default the runner launches the Chromium inside the image. To use a remote browser instead, set:

| Variable | Meaning |
| :--- | :--- |
| `FLAGMATRIX_BROWSER_WS_ENDPOINT` | WebSocket URL of a Playwright browser server. The runner calls `chromium.connect(url)` instead of launching |
| `FLAGMATRIX_BROWSER_CONNECT_HEADERS` | JSON object of headers sent on the connection, for credentials |

(`runner.browserWsEndpoint` in `flagmatrix.yml` is the file equivalent.)

The runner connects with `chromium.connect(url, { headers, timeout: 30000 })`. If the connection fails, the error says which endpoint (credentials and query string removed) and what to check.

### Local test

```sh
npx playwright run-server --port 3333
FLAGMATRIX_BROWSER_WS_ENDPOINT=ws://localhost:3333/ npx flagmatrix check ...
```

The Playwright server and the FlagMatrix runner must use compatible Playwright versions. The image pins `1.65.1`; run the server with the same version (`npx playwright@1.65.1 run-server --port 3333`).

The repository verifies this path with an integration test that starts `playwright run-server` itself, runs a matrix through `chromium.connect` with extra headers, and checks that a bad endpoint fails with an actionable message that does not leak the query string:

```sh
cd flagmatrix
npm run build
FLAGMATRIX_IT=1 npm test --workspace @flagmatrix/runner
```

The remote-browser tests (`engine runs a matrix through a remote Playwright browser server (chromium.connect)` and `a bad remote endpoint fails with an actionable message`) passed with `playwright@1.65.1`. The test needs Chromium for that Playwright version (`npx playwright install chromium`); if `run-server` cannot start it skips and says why. Tests that launch a local Chromium also need it, or `FLAGMATRIX_CHROMIUM_PATH`.

In compose, run the server as its own service and set `FLAGMATRIX_BROWSER_WS_ENDPOINT: ws://playwright:3000/` on FlagMatrix.

### Hard requirement: network reachability

The remote browser loads your app and calls the shim. It must be able to reach both:

- the app URL (`apps[].url`),
- the shim URL used for rerouted requests (`FLAGMATRIX_SHIM_URL`, as seen from the browser).

A hosted browser cannot reach `http://shop:3000` on your compose network. Use a tunnel or public staging URLs, and set `FLAGMATRIX_SHIM_URL` to an address the remote browser can reach.

## Providers

Be aware of what is and is not tested here: the generic mechanism is `chromium.connect` with a WebSocket endpoint and headers. We have not verified either provider below end to end.

**BrowserStack.** Exposes a Playwright endpoint of the form `wss://cdp.browserstack.com/playwright?caps=<url-encoded JSON>`. Their documentation says Playwright connects with `chromium.connect`; if that holds for your plan, set the endpoint to that URL, with credentials inside `caps` per their docs. Use BrowserStack Local for apps that are not public. Check their Playwright docs for the exact connect method (`connect` versus `connectOverCDP`) and supported versions; `FLAGMATRIX_BROWSER_WS_ENDPOINT` uses `connect`.

**Sauce Labs.** Playwright runs on Sauce through `saucectl` (a test-runner CLI), not a plain WebSocket endpoint you can point `chromium.connect` at. FlagMatrix does not support Sauce Labs directly. Options: run a self-hosted Playwright server in a Sauce-reachable network, or use another provider.

Other providers that expose a Playwright server endpoint (LambdaTest, self-hosted Selenium Grid 4 with Playwright, or a plain `playwright run-server`) should work through the same variables.

## Credentials

Never commit credentials. Put them in environment variables from your CI secret store or docker secrets:

```yaml
    environment:
      FLAGMATRIX_BROWSER_WS_ENDPOINT: wss://cdp.example.com/playwright?caps=${BROWSER_CAPS}
      FLAGMATRIX_BROWSER_CONNECT_HEADERS: '{"Authorization":"Bearer ${BROWSER_TOKEN}"}'
```

Compose substitutes `${...}` from your shell or an untracked `.env` file. Add `.env` to `.gitignore`. Note that credentials embedded in the WebSocket URL may appear in logs of intermediaries; prefer headers when the provider supports them.

## Limits

Remote browsers add latency to every step. Lower `FLAGMATRIX_MAX_WORKERS` if the provider caps parallel sessions.
