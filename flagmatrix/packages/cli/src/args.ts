/** Tiny argument parser: --name value, --name=value, boolean flags, repeatable list flags. */
export class UsageError extends Error {
  readonly exitCode = 2;
}
/** Flagsmith, shim, server or browser unreachable. */
export class InfraError extends Error {
  readonly exitCode = 3;
}

export type OptionKind = "string" | "boolean" | "list";
export type OptionSpec = Record<string, OptionKind>;

export interface Parsed {
  strings: Record<string, string>;
  lists: Record<string, string[]>;
  flags: Set<string>;
}

export function parseArgs(args: string[], spec: OptionSpec): Parsed {
  const out: Parsed = { strings: {}, lists: {}, flags: new Set() };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-h") { out.flags.add("help"); continue; }
    if (!arg.startsWith("--")) throw new UsageError(`Unexpected argument: ${arg}`);
    const eq = arg.indexOf("=");
    const name = arg.slice(2, eq === -1 ? undefined : eq);
    const kind = name === "help" ? "boolean" : spec[name];
    if (!kind) throw new UsageError(`Unknown option --${name}`);
    if (kind === "boolean") {
      if (eq !== -1) throw new UsageError(`--${name} does not take a value`);
      out.flags.add(name);
      continue;
    }
    const value = eq !== -1 ? arg.slice(eq + 1) : args[++i];
    if (value === undefined || (eq === -1 && value.startsWith("--"))) throw new UsageError(`--${name} requires a value`);
    if (kind === "list") (out.lists[name] ??= []).push(value);
    else out.strings[name] = value;
  }
  return out;
}
