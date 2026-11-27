import { InfraError, UsageError } from "./args.js";
import { main } from "./cli.js";
import { message, resultPrinted } from "./output.js";

const json = process.argv.includes("--json");
main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error: unknown) => {
  const code = error instanceof UsageError ? 2 : 3; // anything unexpected is not a test verdict, so never exit 1
  if (json && !resultPrinted()) console.log(JSON.stringify({ ok: false, exitCode: code, error: message(error) }));
  else if (!json || !(error instanceof UsageError || error instanceof InfraError)) console.error(message(error));
  process.exitCode = code;
});
