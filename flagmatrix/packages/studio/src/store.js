/** Studio-owned persistent data under $FLAGMATRIX_DATA_DIR: apps.json, matrices/<id>.json, secrets.json. */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error?.code === "ENOENT") return fallback; throw new Error(`Could not read ${file}: ${error.message}`); }
}
async function writeJson(file, value, mode) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), mode ? { mode } : undefined);
  await rename(tmp, file);
}

export function createStore(dataDir) {
  const appsFile = path.join(dataDir, "apps.json");
  const secretsFile = path.join(dataDir, "secrets.json");
  const matrixFile = (id) => path.join(dataDir, "matrices", `${id}.json`);
  let queue = Promise.resolve(); // serialise read-modify-write
  const locked = (fn) => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  return {
    dataDir,
    matrixFile,
    listApps: () => readJson(appsFile, []),
    updateApps: (fn) => locked(async () => { const apps = await readJson(appsFile, []); const out = (await fn(apps)) ?? apps; await writeJson(appsFile, out); return out; }),
    readMatrix: (id) => readJson(matrixFile(id), null),
    writeMatrix: (id, matrix) => writeJson(matrixFile(id), matrix),
    secrets: () => readJson(secretsFile, {}),
    updateSecrets: (fn) => locked(async () => { const s = await readJson(secretsFile, {}); const out = (await fn(s)) ?? s; await writeJson(secretsFile, out, 0o600); return out; }),
  };
}
