# Releasing

Every merge to `main` runs [`workflows/release.yml`](workflows/release.yml):

1. **CI** — the full [`ci.yml`](workflows/ci.yml) (Node packages, Java shim, Docker smoke test, demo end-to-end). Nothing ships if it fails.
2. **Docker Hub** — `flagmatrix/` is built for `linux/amd64` and `linux/arm64` and pushed as `<user>/flagmatrix:latest`, `:<version>` and `:sha-<commit>`.
3. **npm** — `flagmatrix@<version>` is published (with provenance once the repo is public; npm rejects provenance from private repos), **only if that version isn't on npm yet**. To ship a new CLI, bump `version` in `flagmatrix/packages/cli/package.json` in your PR (the Docker `:<version>` tag follows the same number).
4. **GitHub release** — when step 3 published a new version, a `v<version>` release is created with install links for npm, Docker, the Claude Code plugin and the agent skill.
5. **AWS** — the commit is bundled to S3 and [`crave/deploy/aws/deploy.sh`](../crave/deploy/aws/deploy.sh) runs on the EC2 instance through SSM with the image from step 2, then the public demo is smoke-tested (the Studio answers: 401 when it has a password, 200 when it is open). The demo's domain is `SITE_DOMAIN` in the server's `.env` (currently `flagmatrix.duckdns.org` on an Elastic IP); `deploy.sh` keeps it.

No long-lived credentials are stored for npm or AWS: npm uses Trusted Publishing and AWS uses GitHub OIDC. Only the Docker Hub token is a secret.

## One-time setup

| Where | What |
| :--- | :--- |
| Repo variables | `DOCKERHUB_USERNAME`, `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION`, `DEPLOY_BUCKET`, `DEPLOY_INSTANCE_ID`, `DEMO_URL` |
| Repo secret | `DOCKERHUB_TOKEN` — Docker Hub → Account settings → Personal access tokens → Read & Write |
| npm | npmjs.com → package `flagmatrix` → Settings → Trusted Publisher → GitHub Actions: owner `Saad-Surve`, repo `flagmatrix`, workflow `release.yml`, environment empty |
| GitHub environment | `aws-demo`, deployments limited to `main` |
| AWS | IAM OIDC provider `token.actions.githubusercontent.com` and role `flagmatrix-github-deploy`, trusted only for GitHub's immutable subject `repo:Saad-Surve@95091209/flagmatrix@1473458392:environment:aws-demo` (owner and repo IDs, so a renamed or re-created repo can't assume it), allowed to put the one bundle object in the deploy bucket and run `AWS-RunShellScript` on the one demo instance |

Run it by hand from the Actions tab (**Release → Run workflow**) to redeploy without a code change.

## Credentials on the public demo

`deploy.sh` keeps these in `/opt/fm2/crave/.env` on the instance (never in git):

| Key | Used for |
| :--- | :--- |
| `FLAGMATRIX_STUDIO_TOKEN` | Studio password (any user name) |
| `FLAGSMITH_ADMIN_PASSWORD` | Flagsmith admin `admin@flagmatrix.local`; replaces the repo's demo password on every deploy |

Read them with `aws ssm start-session --target <instance>` and `sudo grep -E 'STUDIO_TOKEN|ADMIN_PASSWORD' /opt/fm2/crave/.env`.
