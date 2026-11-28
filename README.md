# FlagMatrix monorepo

FlagMatrix shows every feature-flag × user-segment version of your app side by side, replays a user
flow in each one, explains in plain English which combination breaks, and keeps your Flagsmith
experiment data clean while doing it.

| Folder | What it is |
| :--- | :--- |
| [`flagmatrix/`](flagmatrix/) | **The product.** Java Safe Shim, runner, Studio, CLI and contracts. Builds, tests and runs on its own. Start with [`flagmatrix/README.md`](flagmatrix/README.md) and [`flagmatrix/docs/`](flagmatrix/docs/). |
| [`demo/`](demo/) | **A demo suite** that uses FlagMatrix exactly like an outside team would: self-hosted Flagsmith, the Crave app (Node + Java), a seeder and a docker-compose file. See [`demo/README.md`](demo/README.md) and the video walkthrough [`demo/DEMO_SCRIPT.md`](demo/DEMO_SCRIPT.md). |

```sh
cd demo && docker compose up --build      # Flagsmith, Crave and FlagMatrix; then open http://localhost:4000
```

More: [`docs/REVIEW.md`](docs/REVIEW.md) (review of this version against the brief),
[`docs/MORNING_SUMMARY.md`](docs/MORNING_SUMMARY.md), [`docs/proposal.md`](docs/proposal.md) (original proposal).
CI: [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
