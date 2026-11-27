// Generates schema/plan.schema.json from the zod `Plan` contract.
// `io: "input"` describes what a client SENDS, so fields with zod defaults
// (baseline, extra, viewport.isMobile) are optional. Cross-field rules
// (unique slot ids) cannot be expressed in JSON Schema and are enforced in code.
// Run with `--check` to fail when the committed file is stale.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Plan } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, "../schema/plan.schema.json");
const schema = z.toJSONSchema(Plan, { io: "input", target: "draft-2020-12" });
const text = `${JSON.stringify(schema, null, 2)}\n`;

if (process.argv.includes("--check")) {
  let current = "";
  try { current = readFileSync(out, "utf8"); } catch { /* missing */ }
  if (current !== text) {
    console.error("plan.schema.json is stale; run `npm run schema --workspace @flagmatrix/contracts`");
    process.exit(1);
  }
  console.log("plan.schema.json is up to date");
} else {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  console.log(`wrote ${out}`);
}
