# Quickstart: add FlagMatrix to your Flagsmith compose file in 5 minutes

## Prerequisites

- Docker with Compose v2.
- A running self-hosted Flagsmith in a compose file (API reachable from other services, for example `http://flagsmith:8000/api/v1`).
- A web app you can open at a URL that the FlagMatrix container can reach (for example `http://shop:3000` on the same compose network).
- At least one feature flag in a Flagsmith environment. Segments and experiments are used if you have them.

## 1. Create an admin API token

FlagMatrix reads your project structure through the Flagsmith **admin** API, so the client-side environment key is not enough. Two kinds of token work:

**Recommended: an Organisation API key.**

1. In the Flagsmith dashboard open **Organisation settings → API Keys**.
2. Create a key named `flagmatrix` and copy it. It is shown once.

FlagMatrix sends it as `Authorization: Api-Key <key>`.

**Alternative: a user auth token.**

```sh
curl -s -X POST http://localhost:8000/api/v1/auth/login/ \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"..."}'
# {"key":"<token>"}
```

FlagMatrix sends it as `Authorization: Token <token>`. This token acts as that user, so prefer an Organisation API key (see [security](security.md)).

The scheme is auto-detected: a token containing a `.` is tried as `Api-Key`, anything else as `Token`, and a 401 is retried once with the other scheme. If detection guesses wrong, set `FLAGSMITH_ADMIN_AUTH_SCHEME=Token` or `Api-Key` (yml: `flagsmith.adminAuthScheme`).

Save the token to a file, not to your compose file:

```sh
mkdir -p secrets && umask 077
printf '%s' 'PASTE_TOKEN_HERE' > secrets/flagsmith_admin_token
echo secrets/ >> .gitignore
```

## 2. Add the service

Add this to your existing `docker-compose.yml` (a commented copy is in [`examples/docker-compose.flagmatrix.yml`](../examples/docker-compose.flagmatrix.yml)):

```yaml
services:
  flagmatrix:
    image: saadsurve1702/flagmatrix:latest        # or: build: ./flagmatrix
    environment:
      FLAGSMITH_API_URL: http://flagsmith:8000/api/v1
      FLAGSMITH_ADMIN_TOKEN_FILE: /run/secrets/flagsmith_admin_token
      FLAGSMITH_BROWSER_API_URL: http://localhost:8000/api/v1
    secrets: [flagsmith_admin_token]
    ports: ["127.0.0.1:4000:4000", "127.0.0.1:4001:4001"]
    volumes: ["flagmatrix-data:/data"]

secrets:
  flagsmith_admin_token:
    file: ./secrets/flagsmith_admin_token

volumes:
  flagmatrix-data:
```

`image: saadsurve1702/flagmatrix:latest` is published on Docker Hub for linux/amd64 and linux/arm64. To build from source instead, use `build: ./flagmatrix` (the directory containing the `Dockerfile`).

`FLAGSMITH_BROWSER_API_URL` must be the Flagsmith URL exactly as your app's browser code uses it (see [browser apps](browser-apps.md)). `FLAGSMITH_ADMIN_TOKEN_FILE` is read as the whole file, trimmed, or as `NAME=value` lines (the first name ending in `TOKEN`).

```sh
docker compose up -d flagmatrix
docker compose logs -f flagmatrix
```

## 3. Open the Studio

Go to <http://localhost:4000>. The setup screens:

1. **Connect.** Shows whether Flagsmith is reachable and the token is accepted. Errors say which: unreachable, unauthorized, or missing token.
2. **Project and environment.** Picked from the admin API.
3. **App URL.** How the FlagMatrix container reaches your app, for example `http://shop:3000`. Optionally a public URL for the "open app" link.
4. **Flow.** The steps to replay: "Add to cart → Checkout → Place order". Targets are tried by `data-testid`, then `id`, then CSS.
5. **Review.** The generated matrix in plain English: your flags and variants, segments with their priority, and running experiments with traffic split. Mobile (390×844) can be added for the riskiest combination.
6. **Run.** Every version runs in parallel. Failing tiles open a drawer with the annotated screenshot and a one-line explanation.

Prefer files over clicks? Apps, flows and the generator options can be set in [`flagmatrix.yml`](configuration.md#flagmatrixyml); those apps appear in the Studio read-only. `flagmatrix doctor` checks the setup from the command line.

## 4. Point your app at the shim

The shim listens on port 4001 and passes everything without a slot straight to Flagsmith. Check it with `curl http://localhost:4001/__flagmatrix/health` (`{"ok":true}`).

- **Browser-only app:** nothing to change. Tiles reroute requests to `FLAGSMITH_BROWSER_API_URL` to the shim ([details](browser-apps.md)).
- **Server-side SDK:** point the SDK's API URL at `http://flagmatrix:4001/api/v1/` and use the identity `fm:<slot>:<user>` when the request has the `fm_slot` cookie ([verified snippets and a one-request wiring test](server-side-sdks.md)). Do this for a staging or preview deployment first.

Press **Run** in the Studio. A passing run ends with: "No test data reached your experiment. Flagsmith confirms 0 test users and 0 experiment events were stored during this run."

## Troubleshooting

| Symptom | Cause |
| :--- | :--- |
| Connect screen says `unauthorized` | Wrong token, or wrong scheme: set `FLAGSMITH_ADMIN_AUTH_SCHEME` |
| `unreachable` | `FLAGSMITH_API_URL` is not reachable from the FlagMatrix container. Use the compose service name, not `localhost` |
| Every tile fails at `goto` | App URL is not reachable from the container |
| Server-rendered flags do not change between tiles | The backend is not yet using the shim and the `fm:` identity |
| Run returns 409 `busy` | Another run is in progress; runs are single-flight |
| Container exits right away with `FlagMatrix cannot start` | Invalid `flagmatrix.yml`; the message lists every problem (exit code 2) |
