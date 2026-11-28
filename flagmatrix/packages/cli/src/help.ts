export const EXIT_CODES = `Exit codes:
  0  every version passed and no test data reached your experiment
  1  a version failed, or test data leaked into Flagsmith
  2  usage or configuration error (bad flags, invalid flagmatrix.yml, unknown app)
  3  infrastructure error (Flagsmith, the Safe Shim, the FlagMatrix server or the browser is unreachable)`;

export const MAIN_HELP = `flagmatrix — test every combination of your Flagsmith flags, segments and experiments, without touching your experiment data.

Usage: flagmatrix <command> [options]

Commands:
  init     Generate a matrix.json from what exists in Flagsmith
  plan     Show which versions (tiles) a matrix will test
  check    Run the matrix in real browsers (locally, or against a FlagMatrix server)
  doctor   Check the setup: config, Flagsmith, Safe Shim, browser

Global options:
  --config <file>   flagmatrix.yml (default: $FLAGMATRIX_CONFIG, /config/flagmatrix.yml or ./flagmatrix.yml)
  --json            Print machine-readable JSON on stdout and nothing else
  -h, --help        Show help (also: flagmatrix <command> --help)
  --version         Print the version

${EXIT_CODES}

Environment: FLAGSMITH_API_URL, FLAGSMITH_ADMIN_TOKEN(_FILE), FLAGSMITH_ADMIN_AUTH_SCHEME, FLAGMATRIX_SHIM_URL,
FLAGMATRIX_CHROMIUM_PATH, FLAGMATRIX_BROWSER_WS_ENDPOINT, FLAGMATRIX_BROWSER_CONNECT_HEADERS. Flags win over environment, which wins over the file.`;

export const INIT_HELP = `flagmatrix init — build a matrix.json from your real Flagsmith segments, multivariate flags and running experiments.

Usage:
  flagmatrix init --config flagmatrix.yml --app <id> [--out matrix.json]
  flagmatrix init --app-url <url> --environment <name|id|key> [--project <name|id>] [options]

Options:
  --app <id>               Take app URL, project/environment, features and flows from flagmatrix.yml
  --app-url <url>          Where the browsers reach your app (without --app)
  --project <name|id>      Flagsmith project (optional when the token sees a single project)
  --environment <x>        Environment name, id or client-side key (default: FLAGSMITH_ENVIRONMENT_KEY)
  --flagsmith-api <url>    Admin API URL (default: FLAGSMITH_ADMIN_API_URL / FLAGSMITH_API_URL)
  --token <token>          Admin token (default: FLAGSMITH_ADMIN_TOKEN or its _FILE)
  --browser-api-url <url>  Flagsmith URL as your app's browser code sees it
  --feature <name>         Also force this (non-multivariate) flag; repeatable
  --mobile                 Add a 390x844 mobile tile for the riskiest combination
  --flows-from <file>      Reuse flows, viewport, assertions and extra tiles of an existing matrix.json
  --out <file>             Output file (default: the app's matrix path, else matrix.json)
  --name <name>            Matrix name
  --json                   Machine-readable output

Exit codes:
  0  matrix generated and written
  2  invalid arguments or configuration (for example, a missing admin token or unknown environment)
  3  generation failed (for example, Flagsmith rejected the request or the output file could not be written)`;

export const PLAN_HELP = `flagmatrix plan — show the versions (tiles) a matrix will test. Nothing is run.

Usage:
  flagmatrix plan [--matrix matrix.json]
  flagmatrix plan --config flagmatrix.yml --app <id>

Options:
  --matrix <file>   Matrix file (default: matrix.json)
  --app <id>        App from flagmatrix.yml (generates the matrix from Flagsmith if it has none)
  --flow <id>       Accepted for symmetry with check (plans do not depend on the flow)
  --output <file>   Write the Plan JSON to a file
  --json            Print the Plan as JSON

Exit codes:
  0  plan generated
  2  invalid arguments, configuration or matrix file
  3  planning failed (for example, an unknown flow, a Flagsmith request failed, or the output file could not be written)`;

export const CHECK_HELP = `flagmatrix check — replay a flow on every version in real browsers and report what breaks.

Usage:
  flagmatrix check --server <url> --app <id> [--flow <id>]       against a running FlagMatrix server (CI)
  flagmatrix check --matrix matrix.json [--url <app-url>]         locally, with your own Safe Shim
  flagmatrix check --config flagmatrix.yml --app <id>             locally, app taken from flagmatrix.yml

Options:
  --server <url>      FlagMatrix server (Studio) URL; it runs the browsers (POST /api/run)
  --token <token>     Studio token for --server (default: FLAGMATRIX_STUDIO_TOKEN)
  --app <id>          App id (server mode, or flagmatrix.yml app)
  --flow <id>         Flow to replay (default: the matrix's first flow)
  --matrix <file>     Matrix file (default: matrix.json)
  --url <url>         Override where the browsers reach the app
  --shim-url <url>    Safe Shim URL (default: FLAGMATRIX_SHIM_URL or http://localhost:4001)
  --report <file>     HTML report path (default: flagmatrix-report.html)
  --json              Print the result as JSON on stdout (the HTML report is still written)

${EXIT_CODES}`;

export const DOCTOR_HELP = `flagmatrix doctor — check that FlagMatrix can do its job. Prints a checklist.

Checks: config file, Flagsmith reachable and token accepted, each app's Flagsmith environment, Safe Shim health, browser launch/connect.

Usage: flagmatrix doctor [--config flagmatrix.yml] [--shim-url <url>] [--skip-browser] [--json]

Exit codes:
  0  everything works
  2  flagmatrix.yml / environment configuration is invalid
  3  something is unreachable or misconfigured (Flagsmith, token, shim, browser)`;
