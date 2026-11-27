import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { isExperimentSafe, RunReport } from "@flagmatrix/contracts";

export interface RunSummary {
  runId: string;
  flowId: string;
  startedAt: string;
  finishedAt?: string;
  summary: RunReport["summary"];
  experimentSafe: boolean;
  failingTiles: Array<{ slotId: string; label: string; caption: string }>;
}

const SAFE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Run reports as JSON files under `<dir>/<appId>/<runId>.json`. */
export class RunHistory {
  private readonly dir: string;

  /** `dir` is the data dir (runs go to `<dir>/runs/...`) or the runs dir itself (a directory named "runs"). */
  constructor(dir: string) {
    this.dir = path.basename(dir) === "runs" ? dir : path.join(dir, "runs");
  }

  async save(appId: string, report: RunReport): Promise<void> {
    const file = this.file(appId, report.runId);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(report), "utf8");
    await rename(tmp, file);
  }

  /** Newest first. */
  async list(appId: string, limit = 50): Promise<RunSummary[]> {
    let names: string[];
    try {
      names = (await readdir(path.dirname(this.file(appId, "x")))).filter((n) => n.endsWith(".json"));
    } catch {
      return [];
    }
    const reports = (await Promise.all(names.map((n) => this.get(appId, n.slice(0, -5)).catch(() => null))))
      .filter((r): r is RunReport => !!r)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
    return reports.map((report) => {
      const slots = new Map(report.plan.slots.map((s) => [s.id, s]));
      return {
        runId: report.runId,
        flowId: report.flowId,
        startedAt: report.startedAt,
        ...(report.finishedAt ? { finishedAt: report.finishedAt } : {}),
        summary: report.summary,
        experimentSafe: isExperimentSafe(report),
        failingTiles: report.results
          .filter((r) => r.status === "failed" || r.status === "error")
          .map((r) => ({ slotId: r.slotId, label: slots.get(r.slotId)?.label ?? r.slotId, caption: r.failure?.caption ?? "Failed" })),
      };
    });
  }

  async get(appId: string, runId: string): Promise<RunReport | null> {
    if (!SAFE.test(appId) || !SAFE.test(runId)) return null;
    try {
      return RunReport.parse(JSON.parse(await readFile(this.file(appId, runId), "utf8")));
    } catch {
      return null;
    }
  }

  private file(appId: string, runId: string): string {
    if (!SAFE.test(appId) || !SAFE.test(runId)) throw new Error("Invalid app or run id");
    return path.join(this.dir, appId, `${runId}.json`);
  }
}
