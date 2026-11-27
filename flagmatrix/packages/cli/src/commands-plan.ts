import { writeFile } from "node:fs/promises";
import path from "node:path";
import { generatePlan, getFlow } from "@flagmatrix/runner";
import { parseArgs, UsageError } from "./args.js";
import { findApp, loadCliConfig, readMatrixFile, resolveAppMatrix } from "./context.js";
import { PLAN_HELP } from "./help.js";
import { Output } from "./output.js";

export async function planCommand(args: string[], json: boolean, configPath?: string): Promise<number> {
  const parsed = parseArgs(args, { matrix: "string", app: "string", flow: "string", output: "string", json: "boolean", config: "string" });
  if (parsed.flags.has("help")) { console.log(PLAN_HELP); return 0; }
  const out = new Output(json);
  let matrix;
  if (parsed.strings.app || (!parsed.strings.matrix && configPath)) {
    const config = await loadCliConfig(configPath);
    matrix = (await resolveAppMatrix(config, findApp(config, parsed.strings.app), (t) => out.warn(t))).matrix;
  } else {
    matrix = await readMatrixFile(path.resolve(parsed.strings.matrix ?? "matrix.json"));
  }
  if (parsed.strings.flow) getFlow(matrix, parsed.strings.flow); // validates the id
  let plan;
  try {
    plan = generatePlan(matrix);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (parsed.strings.output) await writeFile(path.resolve(parsed.strings.output), `${JSON.stringify(plan, null, 2)}\n`);
  out.result(plan);
  const persona = matrix.dimensions.find((d) => d.kind === "persona");
  out.log(`${matrix.name}: ${plan.totalCombinations} combinations -> ${plan.slots.length} tiles (${plan.strategy})`);
  out.log(`Flows: ${matrix.flows.map((f) => f.id).join(", ")}\n`);
  for (const slot of plan.slots) {
    const tags = [slot.baseline ? "baseline" : "", slot.extra ? `${slot.viewport.label.toLowerCase()} ${slot.viewport.width}x${slot.viewport.height}` : ""].filter(Boolean).join(", ");
    const who = persona ? persona.values.find((v) => v.id === slot.picks[persona.id])?.description : undefined;
    out.log(`  ${slot.id.padEnd(8)} ${slot.label}${tags ? `  [${tags}]` : ""}${who ? `\n           ${who}` : ""}`);
  }
  return 0;
}
