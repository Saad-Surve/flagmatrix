// Bundles the CLI and the workspace packages (contracts, runner, zod, yaml) into one file.
// Playwright stays external: it is a real dependency, resolved from the user's node_modules.
import { readFileSync, chmodSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/flagmatrix.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["playwright", "playwright-core"],
  define: { FLAGMATRIX_VERSION: JSON.stringify(pkg.version) },
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __fmCreateRequire } from "node:module";\nconst require = __fmCreateRequire(import.meta.url);',
  },
  legalComments: "none",
  logLevel: "warning",
});
chmodSync("dist/flagmatrix.js", 0o755);
