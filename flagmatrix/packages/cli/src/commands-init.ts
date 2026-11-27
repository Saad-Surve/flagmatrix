import { writeFile } from "node:fs/promises";
import path from "node:path";
import { generatePlan, FlagsmithAdmin, generateMatrix, usableEnvironmentKey, verifyPersonas, type ResolvedApp } from "@flagmatrix/runner";
import { parseArgs, UsageError } from "./args.js";
import { findApp, flagsmith, loadCliConfig, readMatrixFile, requireAdmin } from "./context.js";
import { INIT_HELP } from "./help.js";
import { Output } from "./output.js";

export async function initCommand(args: string[], json: boolean, configPath?: string): Promise<number> {
  const parsed = parseArgs(args, {
    app: "string", "app-url": "string", project: "string", environment: "string", "flagsmith-api": "string", token: "string",
    "browser-api-url": "string", feature: "list", mobile: "boolean", "flows-from": "string", out: "string", name: "string",
  });
  if (parsed.flags.has("help")) { console.log(INIT_HELP); return 0; }
  const s = parsed.strings;
  const out = new Output(json);
  const config = await loadCliConfig(configPath);

  let app: ResolvedApp | undefined;
  if (s.app) app = findApp(config, s.app);
  else if (!s["app-url"] && config.apps.length === 1) app = config.apps[0];
  const appUrl = s["app-url"] ?? app?.url;
  if (!appUrl) throw new UsageError('init needs --app-url <url>, or --config <file> --app <id>. See "flagmatrix init --help".');

  const admin = requireAdmin(config, { apiUrl: s["flagsmith-api"], token: s.token });
  const client = new FlagsmithAdmin(admin);
  const keyRef = usableEnvironmentKey(process.env.FLAGSMITH_ENVIRONMENT_KEY);
  const environment = await flagsmith(client.resolveEnvironment({
    project: s.project ?? app?.flagsmith.project,
    environment: s.environment ?? app?.flagsmith.environment,
    environmentKey: s.environment ? undefined : app?.flagsmith.environmentKey ?? keyRef,
  }));

  const source = s["flows-from"] ? await readMatrixFile(path.resolve(s["flows-from"])) : undefined;
  const features = [...(app?.generate.features ?? []), ...(parsed.lists.feature ?? [])];
  let generated;
  try {
    generated = await flagsmith(generateMatrix({
      admin: client, environmentKey: environment.apiKey, appUrl,
      browserApiUrl: s["browser-api-url"] ?? app?.flagsmith.browserApiUrl ?? config.flagsmith.browserApiUrl,
      flows: app?.flows ?? [], features, mobile: parsed.flags.has("mobile") || app?.generate.mobile,
      name: s.name ?? app?.name, ...(source ? { sourceMatrix: source } : {}),
    }));
  } catch (error) {
    if (error instanceof Error && /^(generate\.features|Nothing to test)/.test(error.message)) throw new UsageError(error.message);
    throw error;
  }
  const { matrix, warnings, notes, catalog } = generated;
  for (const note of notes) out.log(note);

  const persona = matrix.dimensions.find((d) => d.kind === "persona");
  if (persona) {
    out.log("\nUser types (real segments; traits derived to land in each):");
    for (const v of persona.values) out.log(`  ${v.id.padEnd(20)} ${v.description ?? ""}\n  ${"".padEnd(20)} ${JSON.stringify(v.traits)}`);
  }
  const flagDims = matrix.dimensions.filter((d) => d.kind === "flag");
  out.log("\nFlags (forced per tile):");
  for (const d of flagDims) out.log(`  ${d.label} [${d.feature}]${d.experiment ? ` - running experiment "${d.experiment}"` : ""}: ${d.values.map((v) => v.id + (v.control ? "*" : "")).join(", ")}`);

  const verification = await verifyPersonas({ apiUrl: matrix.flagsmith.apiUrl, environmentKey: environment.apiKey, matrix, catalog }).catch(() => []);
  if (verification.length) {
    out.log("\nVerification against live Flagsmith (transient identities, nothing stored):");
    for (const v of verification) out.log(`  ${v.ok ? "ok  " : "FAIL"} ${v.persona.padEnd(20)} ${v.detail}`);
    for (const v of verification) if (!v.ok) warnings.push(`persona "${v.persona}" did not behave as derived: ${v.detail}`);
  }
  const plan = generatePlan(matrix);
  out.log(`\n${plan.totalCombinations} combinations -> ${plan.slots.length} tiles (${plan.strategy}), ${matrix.flows.length} flow(s)`);
  for (const w of warnings) out.warn(`warning: ${w}`);

  const file = path.resolve(s.out ?? app?.matrixPath ?? "matrix.json");
  await writeFile(file, `${JSON.stringify(matrix, null, 2)}\n`, "utf8");
  out.log(`\nWrote ${file}`);
  out.result({ file, matrix, warnings, notes, verification, tiles: plan.slots.length, combinations: plan.totalCombinations });
  return 0;
}
