# FlagMatrix

FlagMatrix is a local feature-flag test studio: define flag and persona combinations in a `matrix.json`, replay a checkout flow in isolated browser contexts, and inspect failures side by side before shipping.

## Quick start

Requirements: Docker with Compose, or Node.js 22+ for local development.

```sh
docker compose up --build
```

Open the Studio at [http://localhost:4000](http://localhost:4000). The Crave demo app is at [http://localhost:3000](http://localhost:3000), the self-hosted Flagsmith API at [http://localhost:8000](http://localhost:8000), and the runner API at [http://localhost:4002](http://localhost:4002). Stop the stack with `Ctrl+C`; use `docker compose down` to stop it later.

The compose stack is intended for local demos. Do not expose it publicly with the development database password or Django secret. For the demo UI, Crave has a local fallback so it can still render when Flagsmith has not been configured.

## Configure a real Flagsmith environment

The stack starts Flagsmith with Postgres-backed analytics and experimentation. For actual remote evaluation, sign in to the local Flagsmith admin and:

1. Create an organization, project, and development environment; copy the environment's **client key** into `FLAGSMITH_ENVIRONMENT_KEY` in `.env`, then restart the stack.
2. Create `checkout_flow` as a multivariate feature with `classic`, `express_sheet`, and `split_pay` values. Record the `order_placed` metric for `checkout_flow`.
3. Create `delivery_eta_mode` as a JSON feature. Example values: `{"etaMins":18,"fee":29,"label":"Express"}` and `{"etaMins":38,"fee":0,"label":"Standard"}`.
4. Create `free_metro_users` with `plan == "free" AND city_tier == "metro"`, `vip_beta` with `beta_opt_in == true`, and `pro_members` with `plan == "pro"`. Give `vip_beta` higher segment priority.
5. Add `loyalty_upsell_bar` and `surge_fee_banner`, enabled for Free Metro and disabled for VIP Beta/Pro according to the segment precedence you intend to ship.
6. Point server evaluation at `http://shim:4001/api/v1` in Compose. The shim forwards to Flagsmith at `http://flagsmith:8000/api/v1`; its liveness endpoint is `http://localhost:4001/__flagmatrix/health`.

The checkout demo emits an `order_placed` metric request from preview tiles to the Flagsmith events path. The Safe Shim quarantines that request and increments its live blocked-batch counter; this exercises the quarantine path, but it is a demo event rather than an exposure produced by the official Flagsmith SDK.

The current POC does not automatically create a Flagsmith administrator, organization, environment, warehouse connection, or experiment, and Crave uses the server REST endpoint rather than the official Flagsmith SDK. The Flagsmith admin and Postgres Experimentation warehouse connection remain manual setup. Verify the environment has `EXPERIMENTATION_ENABLED` and `USE_POSTGRES_FOR_ANALYTICS` enabled, connect the warehouse in Flagsmith, and confirm the demo produces zero persisted QA identities/events before claiming source-verified experiment safety. Do not put an admin token or password in the repo.

## Matrix and CLI

The shared example is [`packages/contracts/examples/crave.matrix.json`](packages/contracts/examples/crave.matrix.json). It shows the persona and checkout dimensions, the mobile extra tile, and selector-based checkout steps.

After installing the workspaces, run the standalone check against a reachable app:

```sh
npm run build
npm exec --workspace @flagmatrix/cli -- flagmatrix check \
  --matrix ../contracts/examples/crave.matrix.json \
  --url http://localhost:3000 \
  --shim-url http://localhost:4001
```

The check writes a static HTML report to `flagmatrix-report.html` by default and exits non-zero if a flow fails. For the containerized check, use:

```sh
docker compose --profile check run --rm flagmatrix-check
```

The CLI currently ships as a private workspace package, not an npm-published `npx` package. Publishing it as `flagmatrix` requires publishing the CLI and its contracts/runner dependencies or bundling them into a distributable.

The included [GitHub Actions workflow](.github/workflows/flagmatrix.yml) runs the Crave matrix and uploads its report. It intentionally produces a failing check for the known Free Metro + Express Sheet obstruction; replace the demo matrix with your production matrix to use it as a merge gate.

## Optional HTTPS deployment

For a domain whose DNS points to the EC2 host, create A records for the root domain and `crave.<domain>` / `flagsmith.<domain>`, copy `.env.example` to `.env`, then set `SITE_DOMAIN`, `FLAGSMITH_DOMAIN=flagsmith.<your-domain>`, `CRAVE_PUBLIC_URL=https://crave.<your-domain>`, and `FLAGSMITH_PUBLIC_URL=https://flagsmith.<your-domain>`. Open inbound TCP 80/443 and UDP 443, then launch `docker compose --profile tls up --build`. Caddy obtains and renews certificates automatically. The shim and runner ports bind only to loopback; the public Studio proxies runner API and screenshots internally, while direct CLI access on a server should use SSH tunnels or the Compose check profile. Replace the development database password in both Compose's Postgres service and Flagsmith `DATABASE_URL`, and set production Django/warehouse secrets before launch.

Before provisioning AWS, create a $25 monthly budget with alerts at 50% and 80%. Create the `flagmatrix-devs` IAM group with `AmazonEC2FullAccess`, `AmazonSSMFullAccess`, and `CloudWatchLogsFullAccess`, add `dev1-saad` and `dev2-teammate` as separate MFA-protected users, and keep billing/IAM administration restricted to the administrator. Confirm account/region quotas and expected EC2/EBS costs. The execution plan's temporary sandbox is one `t3.large` with a 30 GB gp3 volume in `ap-south-1`; terminate the instance and remove the volume after the demo. This repository does not create AWS resources or enforce the budget.

## Local development

```sh
npm install
npm run build
npm test
npm run typecheck
```

Each package owns its scripts and can also be built or tested independently with `npm run <script> --workspace <workspace-name>`.

## Known deployment work

This POC does not provision AWS resources, IAM users, a billing budget, DNS, or HTTPS certificates. Before a public deployment, create least-privilege AWS access and a budget alert, provide a domain, replace all development secrets, configure Caddy/TLS, and run the acceptance checks in the execution plan. Never commit cloud credentials or Flagsmith admin credentials.
