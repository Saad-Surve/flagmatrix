# Security

## What the admin token can do

FlagMatrix uses one Flagsmith admin token. It reads:

- organisations, projects and environments;
- features, feature states and segments;
- experiments (and their traffic allocations);
- the count of identities starting with `fm:` (`GET /environments/<key>/identities/?q=fm:`);
- Experimentation warehouse connection counts (`total_events_received`).

It writes **only** one thing: the webhook registration, and only when you ask for it in the Studio (and `FLAGMATRIX_PUBLIC_URL` is set).

Flagsmith does not offer a read-only admin scope that covers all of this, so the token you give is as powerful as the Organisation API key or user it belongs to. Prefer an Organisation API key dedicated to FlagMatrix over a personal user token, and revoke it from the Flagsmith dashboard if it leaks. Both `Authorization: Api-Key` and `Authorization: Token` are supported (see [configuration](configuration.md)).

## Handling the token

- Prefer `FLAGSMITH_ADMIN_TOKEN_FILE` with a docker secret over `FLAGSMITH_ADMIN_TOKEN`. Environment variables show up in `docker inspect` and process listings.
- Never put the token in `flagmatrix.yml` as a literal. Use `adminTokenFile`, or `${FLAGSMITH_ADMIN_TOKEN}`.
- Keep the secrets file out of git.

## Protect the Studio

The Studio can start runs and shows screenshots of your app, and the server holds the admin token. Do not expose port 4000 to the internet.

- Bind it to localhost (`127.0.0.1:4000:4000`) or put it behind your VPN or SSO proxy.
- Or set `FLAGMATRIX_STUDIO_TOKEN`; the UI and API then require it (basic-auth password with any user name, or `Authorization: Bearer <token>`). `GET /health` and the signed webhook endpoint stay open. The CLI sends it with `--token` or `FLAGMATRIX_STUDIO_TOKEN`.
- Anyone who reaches the Studio can cause your app to be loaded in a browser from the FlagMatrix container, so treat it like any internal admin tool.

## The shim

- It is a pass-through for non-preview traffic. It sees what your SDKs send to Flagsmith: environment keys (which are public client keys by design), identifiers and traits. It does not see the admin token.
- Port 4001 does not need to be public. Expose it only to the services and browsers that must reach it.
- The plan endpoint (`/__flagmatrix/plan`) controls which slots exist, and `/__flagmatrix/stats` shows counters. Keep 4001 on a private network if untrusted clients could reach it.

## Fail closed

A request that names a slot not in the active plan (header `x-flagmatrix-slot`, or an `fm:slot_<n>:<user>` identity) gets `409` and is never forwarded to Flagsmith. [Server-side SDKs](server-side-sdks.md#is-my-integration-wired) describes a one-request test. Preview traffic cannot reach Flagsmith un-quarantined by misconfiguration. Requests with no slot are forwarded as normal.

## Webhook signature

When the Studio registers a Flagsmith webhook, deliveries are signed with an HMAC; FlagMatrix verifies the signature before triggering a re-run. Requires `FLAGMATRIX_PUBLIC_URL` to be an address Flagsmith can reach.

## Known limitations

- **Third-party integrations still receive identify calls** for transient identities. Flagsmith integrations (Segment, Amplitude, etc.) may be told about `fm:` identities even though nothing is stored in Flagsmith. Disable integrations on the environment you test against, or use a non-production environment.
- **Experiment event delta counts all events in the run window.** Real user traffic during a run shows up as a false alarm, never as a false pass.
- **Remote evaluation only.** Local evaluation and bundled flags bypass the shim.
- **Server-side verification needs the admin token.** Without it the report says shim observations are not proof of what Flagsmith stored.
- Traffic that bypasses the shim (an SDK pointed straight at Flagsmith) cannot be forced or blocked; the post-run verification is what catches it.
