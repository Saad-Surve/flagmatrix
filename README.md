# FlagMatrix

FlagMatrix shows every feature-flag × user-segment combination of your app side by side, replays a
user flow in each one, and explains in plain English which combination breaks. It reads its versions
from Flagsmith and works with the flags you already have, without changing your app code.

This repository has two halves:

- [`flagmatrix/`](flagmatrix/README.md): the product (Safe Shim, runner, Studio, CLI).
- [`crave/`](crave/README.md): the Crave demo, a checkout app wired to a self-hosted Flagsmith that uses FlagMatrix the way an outside team would.

Links:

- Live demo: https://3-107-157-219.sslip.io
- Docker Hub: [`saadsurve1702/flagmatrix`](https://hub.docker.com/r/saadsurve1702/flagmatrix)
- npm: [`flagmatrix`](https://www.npmjs.com/package/flagmatrix)
- Releasing: [`.github/RELEASING.md`](.github/RELEASING.md)

Run the demo locally:

```sh
cd crave && docker compose up --build      # then open http://localhost:4000
```
