import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RunReport } from "@flagmatrix/contracts";

export async function renderHtmlReport(report: RunReport, artifactsDir = "artifacts", artifactBaseUrl?: string, artifactHeaders?: Record<string, string>): Promise<string> {
  const slots = new Map(report.plan.slots.map((slot) => [slot.id, slot]));
  const tiles = await Promise.all(report.results.map(async (result) => {
    const slot = slots.get(result.slotId);
    const heading = slot?.label || result.slotId;
    const badges = [
      slot?.baseline ? `<span class="badge baseline">Baseline</span>` : "",
      slot?.viewport.isMobile ? `<span class="badge mobile">Mobile ${slot.viewport.width}×${slot.viewport.height}</span>` : "",
    ].join("");
    const screenshot = result.finalScreenshot
      ? `<img alt="Final screenshot" src="${await inlineArtifact(result.finalScreenshot, artifactsDir, artifactBaseUrl, artifactHeaders)}">`
      : "";
    const skews = (report.experimentImpacts ?? []).some((impact) => impact.affectedSlotIds.includes(result.slotId));
    const failure = result.failure
      ? `<div class="failure"><p class="caption">${escapeHtml(result.failure.caption)}</p>${result.failure.detail
        ? `<details><summary>Technical detail</summary><pre>${escapeHtml(result.failure.detail)}</pre></details>` : ""}</div>`
      : "";
    const steps = result.steps.map((step) =>
      `<li class="${step.status}"><span>${escapeHtml(step.label ?? step.action)}</span><b>${step.status}</b></li>`).join("");
    return `<article class="tile ${result.status}">${screenshot}<h2>${escapeHtml(heading)} <small class="status ${result.status}">${result.status}</small></h2>`
      + `<div class="meta"><code>${escapeHtml(result.slotId)}</code>${badges}${skews ? `<span class="badge skew">Skews experiment</span>` : ""}</div>${failure}<ol>${steps}</ol></article>`;
  }));
  const { passed, failed, errored } = report.summary;
  const status = failed || errored ? "Needs attention" : "Passed";
  const v = report.verification;
  const verification = v
    ? `Verified against Flagsmith: ${v.previewIdentitiesStored} preview identities stored · ${v.experimentEventsDelta} experiment events recorded during the run`
    : "Server-side verification: not verified (no admin credentials). Shim counts are not proof of server-side storage.";
  const impacts = report.experimentImpacts ?? [];
  const integrity = impacts.length
    ? `<section class="integrity ${impacts.some((impact) => impact.severity === "invalidates") ? "invalidates" : "degrades"}"><h2>Experiment integrity</h2>`
      + impacts.map((impact) => {
        const tiles = impact.affectedSlotIds.map((id) => escapeHtml(slots.get(id)?.label ?? id)).join(", ");
        return `<div class="impact"><p class="impact-msg">${escapeHtml(impact.message)}</p>`
          + `<p class="impact-meta"><b>${impact.severity === "invalidates" ? "Invalidates" : "Degrades"}</b> · ${escapeHtml(impact.experimentName)} · ${escapeHtml(impact.variantLabel)}`
          + `${impact.variantWeight === undefined ? "" : ` (${impact.variantWeight}% of traffic)`} · affected tiles: ${tiles}</p></div>`;
      }).join("") + `</section>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>FlagMatrix report — ${escapeHtml(report.plan.matrixName)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:2rem;color:#17212b;background:#f4f7fa}header{margin-bottom:1.5rem}
.counts{display:flex;gap:.5rem;flex-wrap:wrap;margin:.5rem 0}.count{padding:.15rem .7rem;border-radius:999px;font-weight:600;background:#e4e9ee}
.count.pass{background:#d7f3e0;color:#146c2e}.count.fail{background:#fde0e0;color:#b42318}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem}.tile{background:white;border:1px solid #d5dee7;border-radius:12px;padding:1rem;overflow:hidden}
.tile.failed,.tile.error{border-color:#d94b4b}.tile img{display:block;width:100%;height:auto;border-radius:8px}.tile h2{display:flex;justify-content:space-between;gap:.5rem;font-size:1.1rem}
.status{font-size:.75rem;text-transform:uppercase}.status.passed{color:#146c2e}.status.failed,.status.error{color:#b42318}
.meta{display:flex;gap:.4rem;align-items:center;flex-wrap:wrap;margin-bottom:.5rem}.meta code{font-size:.75rem;color:#6b7a89}
.badge{font-size:.72rem;padding:0 .5rem;border-radius:999px;background:#e8eefc;color:#2a4fa8}.badge.baseline{background:#efe8fc;color:#5b2aa8}
.failure{background:#fff0f0;padding:.75rem;border-radius:8px}.caption{margin:0;font-weight:700;color:#b42318;font-size:1.05rem}
.failure summary{cursor:pointer;margin-top:.5rem;color:#6b7a89}.failure pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.8rem}
.integrity{border:2px solid #d94b4b;background:#fff0f0;border-radius:12px;padding:.75rem 1rem;margin-bottom:1.5rem}.integrity.degrades{border-color:#d9a13a;background:#fff8e6}
.integrity h2{margin:.1rem 0 .5rem;font-size:1.1rem;color:#b42318}.integrity.degrades h2{color:#8a5a00}.impact-msg{margin:.2rem 0;font-weight:700}.impact-meta{margin:.1rem 0 .6rem;font-size:.85rem;color:#6b7a89}
.badge.skew{background:#fde0e0;color:#b42318}
ol{padding:0;list-style:none}li{display:flex;justify-content:space-between;padding:.25rem}li.failed{color:#b42318}
</style></head><body><header><h1>${escapeHtml(report.plan.matrixName)} — ${status}</h1>
<div class="counts"><span class="count pass">${passed} passed</span><span class="count fail">${failed} failed</span><span class="count">${errored} errors</span></div>
<p>Strategy: ${escapeHtml(report.plan.strategy)} · ${report.plan.totalCombinations} combinations → ${report.plan.slots.length} tiles</p>
<p>Run ${escapeHtml(report.runId)} · ${escapeHtml(report.flowId)}</p>
<p>${escapeHtml(verification)}</p>
<p>Quarantine observed by shim: ${report.quarantine.eventBatchesBlocked} event batches blocked, ${report.quarantine.identitiesForcedTransient} transient identities, ${report.quarantine.writesForwarded} writes forwarded.</p></header>
${integrity}<main class="grid">${tiles.join("\n")}</main></body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

async function inlineArtifact(url: string, artifactsDir: string, artifactBaseUrl?: string, artifactHeaders?: Record<string, string>): Promise<string> {
  const relative = url.replace(/^\/artifacts\/+/, "");
  const filename = path.resolve(artifactsDir, relative);
  const root = path.resolve(artifactsDir) + path.sep;
  if (!filename.startsWith(root)) return "";
  try {
    return `data:image/jpeg;base64,${(await readFile(filename)).toString("base64")}`;
  } catch {
    if (!artifactBaseUrl) return "";
    try {
      const response = await fetch(`${artifactBaseUrl.replace(/\/+$/, "")}${url}`, { headers: artifactHeaders });
      if (!response.ok) return "";
      return `data:image/jpeg;base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
    } catch {
      return "";
    }
  }
}
