/**
 * The ONLY module that touches @flagmatrix/runner and @flagmatrix/contracts.
 * Everything else in the Studio receives a `lib` object (see `loadLib`), so tests inject fakes
 * and any change to the runner library API is reconciled here, in one file.
 *
 * Consumed from the runner (product-v2 spec section 4):
 *   RunnerEngine, loadConfig, ConfigError, FlagsmithAdmin, generateMatrix, generatePlan, RunHistory
 * Consumed from contracts: Flow, parseMatrix.
 */

/**
 * Import the library lazily so the server module loads (and tests run) without a built runner.
 * Any export that is still missing is replaced by a stub that throws a readable error when used
 * (see MISSING below), so the Studio still starts and reports the gap instead of crashing.
 */
export async function loadLib() {
  const [runner, contracts] = await Promise.all([import("@flagmatrix/runner"), import("@flagmatrix/contracts")]);
  const lib = {
    RunnerEngine: runner.RunnerEngine,
    loadConfig: runner.loadConfig,
    ConfigError: runner.ConfigError,
    FlagsmithAdmin: runner.FlagsmithAdmin,
    generateMatrix: runner.generateMatrix,
    generatePlan: runner.generatePlan,
    RunHistory: runner.RunHistory,
    adminFetch: runner.adminFetch, // optional: picks the right Authorization scheme (Token / Api-Key)
    parseMatrix: contracts.parseMatrix,
    parseFlows: (flows) => contracts.Flow.array().parse(flows),
  };
  const missing = [];
  for (const [name, value] of Object.entries(lib)) if (value === undefined && name !== "adminFetch") missing.push(name);
  lib.missing = missing;
  return lib;
}

/** Create the in-process engine. Admin credentials are passed per run, not here. */
export function createEngine(lib, config, dataDirArtifacts) {
  return new lib.RunnerEngine({
    shimUrl: config.shimUrl,
    artifactsDir: dataDirArtifacts,
    maxWorkers: config.runner?.maxWorkers,
    chromiumPath: config.runner?.chromiumPath,
    browserWsEndpoint: config.runner?.browserWsEndpoint,
    browserConnectHeaders: config.runner?.browserConnectHeaders,
  });
}

/** Environment reference from the admin client -> the client-side key. */
export const keyOf = (ref) => ref?.apiKey ?? ref?.key ?? ref?.environmentKey;
