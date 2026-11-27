# FlagMatrix documentation

| Doc | What is in it |
| :--- | :--- |
| [quickstart.md](quickstart.md) | Add FlagMatrix to your Flagsmith compose file in 5 minutes |
| [configuration.md](configuration.md) | Environment variables, `flagmatrix.yml` reference, precedence, data volume |
| [server-side-sdks.md](server-side-sdks.md) | Node, Python, Go and Java integration, with the cookie-to-identity helper |
| [browser-apps.md](browser-apps.md) | Browser-only apps, request rerouting, CORS, caption conventions |
| [ci.md](ci.md) | `flagmatrix check`, exit codes, GitHub Actions |
| [cloud-browsers.md](cloud-browsers.md) | Mobile tiles, remote Playwright servers, Sauce Labs and BrowserStack |
| [security.md](security.md) | Admin token scope, exposure, fail-closed behaviour, known limitations |

Examples: [`../examples/docker-compose.flagmatrix.yml`](../examples/docker-compose.flagmatrix.yml), [`../examples/github-actions.yml`](../examples/github-actions.yml). For a complete working setup see `../../demo/`.

Design and decision records live in `design/` and `decisions/`. They are written for contributors, not users.
