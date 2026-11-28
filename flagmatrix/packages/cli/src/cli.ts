import { InfraError, UsageError } from "./args.js";
import { checkCommand } from "./commands-check.js";
import { doctorCommand } from "./commands-doctor.js";
import { initCommand } from "./commands-init.js";
import { planCommand } from "./commands-plan.js";
import { MAIN_HELP } from "./help.js";
import { message } from "./output.js";

declare const FLAGMATRIX_VERSION: string | undefined;
export const VERSION = typeof FLAGMATRIX_VERSION === "string" ? FLAGMATRIX_VERSION : "0.0.0-dev";

/** Pulls the global --json / --config out of the arguments; commands see the rest. */
export function splitGlobals(args: string[]): { rest: string[]; json: boolean; config?: string } {
  const rest: string[] = [];
  let json = false;
  let config: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") json = true;
    else if (arg === "--config") {
      const value = args[++i];
      if (value === undefined || value.startsWith("--")) throw new UsageError("--config requires a value");
      config = value;
    } else if (arg.startsWith("--config=")) config = arg.slice("--config=".length);
    else rest.push(arg);
  }
  return { rest, json, config };
}

export async function main(argv: string[]): Promise<number> {
  const { rest, json, config } = splitGlobals(argv);
  const [command, ...args] = rest;
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(MAIN_HELP);
    return command ? 0 : 2;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(VERSION);
    return 0;
  }
  switch (command) {
    case "init": return initCommand(args, json, config);
    case "plan": return planCommand(args, json, config);
    case "check": return checkCommand(args, json, config);
    case "doctor": return doctorCommand(args, json, config);
    default: throw new UsageError(`Unknown command "${command}". Commands: init, plan, check, doctor. Try "flagmatrix --help".`);
  }
}

