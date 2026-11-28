<div align="center">

# FlagMatrix

**See every version of your app before your users do.**

Test every combination of your [Flagsmith](https://github.com/Flagsmith/flagsmith) flags, segments and experiments in real browsers, in one click, without touching your experiment data.

[Docker image](https://hub.docker.com/r/saadsurve1702/flagmatrix) · [npm CLI](https://www.npmjs.com/package/flagmatrix) · [Live demo](https://3-107-157-219.sslip.io) · [Docs](flagmatrix/docs/quickstart.md)

</div>

![FlagMatrix Studio: every customer type × every checkout variant, two broken combinations found](flagmatrix/docs/images/studio.png)

## Why

Three segments and one A/B/C test make **twelve different checkouts**. You only ever click through one or two of them.

Bugs hide in the combinations, like an upsell bar that only free users see covering a button that only variant B has. And if you test with real accounts, your clicks pollute the experiment you're about to trust.

## What it does

- **Builds the matrix for you.** It reads your real flags, segments and running experiments from Flagsmith.
- **Clicks through your key flow in every version at once**, each in its own real browser, plus the riskiest version on a phone.
- **Explains failures in one sentence a PM can read**, for example *"Loyalty upsell bar covers Place order button"*, with the culprit outlined.
- **Shows the business impact:** *"Express sheet gets 40% of traffic, so this A/B result can't be trusted."*
- **Keeps experiment data clean.** Then it asks Flagsmith to prove it: *0 test users, 0 events stored.*
- **Re-runs by itself** when someone changes a flag.

## How it works

![Architecture](flagmatrix/docs/images/architecture.png)

FlagMatrix is one Docker image with two parts:

- the **Studio** (port 4000) runs your flow in a separate browser for each version;
- the **Safe Shim** (port 4001) gives each version its forced flags from Flagsmith, using throwaway identities that store nothing.

Apps that read flags only in the browser need **zero code changes**. A backend that reads flags needs about five lines ([how](flagmatrix/docs/server-side-sdks.md)).

## Get started

**You need:** self-hosted Flagsmith, a Flagsmith admin token (Organisation settings → API Keys) and your app running at a URL.

### Docker: add one service to your compose file

```yaml
  flagmatrix:
    image: saadsurve1702/flagmatrix:latest
    environment:
      FLAGSMITH_API_URL: http://flagsmith:8000/api/v1
      FLAGSMITH_ADMIN_TOKEN_FILE: /run/secrets/flagsmith_admin_token
    secrets: [flagsmith_admin_token]
    ports: ["127.0.0.1:4000:4000", "4001:4001"]
    volumes: ["flagmatrix-data:/data"]
```

Then open **http://localhost:4000**, pick your app and press **Run**. For the full compose file, including the `secrets:` and `volumes:` blocks it needs, follow the [5-minute quickstart](flagmatrix/docs/quickstart.md).

### npm: the CLI for engineers and CI

```bash
npx flagmatrix init --app-url http://localhost:3000 --environment Development   # build the matrix from Flagsmith
npx flagmatrix check --server http://localhost:4000 --app shop                  # run it; exit 1 on a bug or a data leak
```

`plan` previews the versions and `doctor` checks your setup. See the [CI guide](flagmatrix/docs/ci.md).

### AI agent: let your coding agent do the setup

```bash
npx skills add Saad-Surve/flagmatrix --skill flagmatrix-setup
```

In Claude Code you can install it as a plugin from this repo's marketplace instead:

```text
/plugin marketplace add Saad-Surve/flagmatrix
/plugin install flagmatrix@flagmatrix
```

Then tell Claude Code, Codex, Cursor or Copilot: *"Set up FlagMatrix for this project."* The [skill](skills/flagmatrix-setup/SKILL.md) takes it through these steps:

1. finds your Flagsmith;
2. adds the service;
3. writes the flow from your app's real buttons;
4. wires any backend SDKs;
5. runs the checks.

It never prints or commits your token. Docs for agents are indexed in [`llms.txt`](llms.txt).

## Try the demo

```bash
cd crave && docker compose up --build
```

[Crave](crave/README.md) is a food-delivery app driven by Flagsmith. It has three segments, six flags, a live A/B/C checkout experiment, and two cross-segment bugs planted on purpose.

Open the Studio at http://localhost:4000 and press **Run 13 versions**. You should see 10 pass and 3 fail.

---

**Repo:**

- [`flagmatrix/`](flagmatrix/README.md) is the product: Studio, runner, CLI and Java Safe Shim.
- [`crave/`](crave/README.md) is the demo.
- [`skills/`](skills/flagmatrix-setup/SKILL.md) is the agent setup skill.
- [`AGENTS.md`](AGENTS.md) is for contributors.

MIT licensed. Built for Flagsmith Toggle Wars, Track 03.
