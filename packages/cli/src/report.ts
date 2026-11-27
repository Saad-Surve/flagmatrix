import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RunReport } from "@flagmatrix/contracts";

export async function renderHtmlReport(report: RunReport, artifactsDir = "artifacts", artifactBaseUrl?: string): Promise<string> {
  const tiles = await Promise.all(report.results.map(async (result) => {
    const screenshot = result.finalScreenshot
      ? `<img alt="Final screenshot" src="${await inlineArtifact(result.finalScreenshot, artifactsDir, artifactBaseUrl)}">`
      : "";
    const failure = result.failure
      ? `<div class="failure"><strong>${escapeHtml(result.failure.caption)}</strong><pre>${escapeHtml(result.failure.detail ?? "")}</pre></div>`
      : "";
    const steps = result.steps.map((step) =>
      `<li class="${step.status}"><span>${escapeHtml(step.label ?? step.action)}</span><b>${step.status}</b></li>`).join("");
    return `<article class="tile ${result.status}">${screenshot}<h2>${escapeHtml(result.slotId)} <small>${result.status}</small></h2>${failure}<ol>${steps}</ol></article>`;
  }));
  const status = report.summary.failed || report.summary.errored ? "Needs attention" : "Passed";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>FlagMatrix report — ${escapeHtml(report.plan.matrixName)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:2rem;color:#17212b;background:#f4f7fa}header{margin-bottom:1.5rem}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem}.tile{background:white;border:1px solid #d5dee7;border-radius:12px;padding:1rem;overflow:hidden}
.tile.failed,.tile.error{border-color:#d94b4b}.tile img{display:block;width:100%;height:auto;border-radius:8px}.tile h2{display:flex;justify-content:space-between}
.failure{background:#fff0f0;padding:.75rem;border-radius:8px}.failure pre{white-space:pre-wrap;overflow-wrap:anywhere}li{display:flex;justify-content:space-between;padding:.25rem}li.failed{color:#b42318}
</style></head><body><header><h1>${escapeHtml(report.plan.matrixName)} — ${status}</h1>
<p>Run ${escapeHtml(report.runId)} · ${escapeHtml(report.flowId)} · ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.errored} errors</p>
<p>Quarantine observed by shim: ${report.quarantine.eventBatchesBlocked} event batches blocked, ${report.quarantine.identitiesForcedTransient} transient identities, ${report.quarantine.writesForwarded} writes forwarded.
${report.verification ? "Server-side verification was performed." : "Server-side verification unavailable (no admin credentials configured); shim counts are not proof of server-side storage."}</p></header>
<main class="grid">${tiles.join("\n")}</main></body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

async function inlineArtifact(url: string, artifactsDir: string, artifactBaseUrl?: string): Promise<string> {
  const relative = url.replace(/^\/artifacts\/+/, "");
  const filename = path.resolve(artifactsDir, relative);
  const root = path.resolve(artifactsDir) + path.sep;
  if (!filename.startsWith(root)) return "";
  try {
    return `data:image/jpeg;base64,${(await readFile(filename)).toString("base64")}`;
  } catch {
    if (!artifactBaseUrl) return "";
    try {
      const response = await fetch(`${artifactBaseUrl.replace(/\/+$/, "")}${url}`);
      if (!response.ok) return "";
      return `data:image/jpeg;base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
    } catch {
      return "";
    }
  }
}
