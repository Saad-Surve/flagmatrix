import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.env.PORT ?? 4000);
const runnerUrl = (process.env.RUNNER_URL ?? "http://localhost:4002").replace(/\/+$/, "");
const here = path.dirname(fileURLToPath(import.meta.url));
const matrixPath = process.env.MATRIX_PATH ?? path.resolve(here, "../..", "contracts/examples/crave.matrix.json");

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, "ok", "text/plain");
  if (req.method === "GET" && url.pathname === "/") {
    let matrix;
    try {
      matrix = JSON.parse(await readFile(matrixPath, "utf8"));
    } catch (error) {
      return send(res, 500, `Could not load matrix at ${matrixPath}: ${error instanceof Error ? error.message : String(error)}`, "text/plain");
    }
    return send(res, 200, renderStudio(matrix), "text/html; charset=utf-8");
  }
  if (url.pathname === "/api/state" && req.method === "GET") return proxy(req, res, "/api/state");
  if (url.pathname === "/api/run" && req.method === "POST") return proxy(req, res, "/api/run");
  if (req.method === "GET" && /^\/artifacts\/[^/]+\/slot_\d+\/\d+\.jpg$/.test(url.pathname)) {
    return proxyArtifact(res, url.pathname);
  }
  return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json");
});

server.listen(port, "0.0.0.0", () => console.log(`FlagMatrix Studio listening on ${port}; runner ${runnerUrl}`));

async function proxy(req, res, endpoint) {
  try {
    const body = req.method === "POST" ? await readBody(req) : undefined;
    const response = await fetch(`${runnerUrl}${endpoint}`, {
      method: req.method,
      headers: body ? { "content-type": req.headers["content-type"] ?? "application/json" } : undefined,
      body,
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    const content = Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, {
      "content-type": response.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    });
    res.end(content);
  } catch (error) {
    send(res, 502, JSON.stringify({ error: "runner_unavailable", message: error instanceof Error ? error.message : String(error) }), "application/json");
  }
}

async function proxyArtifact(res, artifactPath) {
  try {
    const response = await fetch(`${runnerUrl}${artifactPath}`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return send(res, response.status, "Screenshot unavailable", "text/plain");
    res.writeHead(200, {
      "content-type": "image/jpeg",
      "cache-control": "public, max-age=3600",
      "x-content-type-options": "nosniff",
    });
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    send(res, 502, `Could not load screenshot: ${error instanceof Error ? error.message : String(error)}`, "text/plain");
  }
}

function renderStudio(matrix) {
  const escapedMatrix = JSON.stringify(matrix).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#10120f"><title>FlagMatrix Studio</title>
<style>
:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#f3f4ed;background:#10120f;font-synthesis:none}*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(ellipse at 70% -20%,#252a1e 0,#10120f 52%);color:#f3f4ed}.shell{max-width:1510px;margin:auto;padding:0 34px 60px}.nav{height:74px;border-bottom:1px solid #ffffff12;display:flex;align-items:center;justify-content:space-between}.brand{display:flex;align-items:center;gap:12px;font-weight:850;font-size:17px;letter-spacing:-.4px}.mark{width:29px;height:29px;background:#d7ff70;border-radius:9px;display:grid;place-items:center;color:#161912;font-size:17px}.brand span:last-child{color:#858a7a;font-size:11px;font-weight:500;letter-spacing:.1px;margin-left:4px}.nav-right{display:flex;align-items:center;gap:9px;color:#9da194;font-size:11px}.dot{width:7px;height:7px;background:#a5ef65;border-radius:50%;box-shadow:0 0 12px #a5ef65}.hero{padding:42px 0 29px;display:flex;justify-content:space-between;align-items:end;gap:22px}.eyebrow{font-size:10px;letter-spacing:1.9px;color:#b8dc75;text-transform:uppercase;font-weight:800}.hero h1{font-size:clamp(32px,4.4vw,51px);line-height:1.03;letter-spacing:-2.3px;margin:12px 0 9px}.hero p{margin:0;color:#9b9f92;font-size:13px;line-height:1.65;max-width:610px}.hero-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:flex-end}.btn{border:1px solid #34382e;background:#1a1d17;border-radius:10px;padding:11px 15px;color:#dfe3d5;font:700 11px inherit;cursor:pointer}.btn:hover{border-color:#656d53}.btn-primary{background:#d7ff70;border:0;color:#171a12;padding:13px 18px;font-weight:850;box-shadow:0 5px 25px #b5e84f22}.btn-primary:hover{background:#e2ff99}.btn-primary:disabled{opacity:.55;cursor:wait}.toolbar{background:#171a15;border:1px solid #292d24;border-radius:15px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:16px}.control-left,.control-right{display:flex;align-items:center;gap:9px;flex-wrap:wrap}.label{font-size:10px;color:#868b7c;font-weight:700;letter-spacing:.5px;text-transform:uppercase}.select{background:#22261e;border:1px solid #34382e;color:#e5e8dc;padding:8px 10px;border-radius:8px;font-size:11px}.tag{border:1px solid #353a2d;border-radius:999px;color:#bbc1af;padding:7px 10px;font-size:10px}.tag strong{color:#e4e9d8}.switch{position:relative;width:35px;height:20px;display:inline-block}.switch input{opacity:0;width:0;height:0}.slider{position:absolute;inset:0;background:#404438;border-radius:99px;cursor:pointer}.slider:before{content:"";position:absolute;width:14px;height:14px;left:3px;top:3px;background:#bdc1b6;border-radius:50%;transition:.2s}.switch input:checked+.slider{background:#7d9d43}.switch input:checked+.slider:before{transform:translateX(15px);background:#efffc6}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:20px}.stat{background:#171a15;border:1px solid #292d24;border-radius:13px;padding:13px 15px;min-height:73px}.stat small{display:block;color:#808678;font-size:9px;text-transform:uppercase;letter-spacing:1px;font-weight:700}.stat strong{display:block;font-size:17px;margin-top:8px;letter-spacing:-.3px}.stat strong.safe{color:#bcf17a}.stat strong.danger{color:#ff8878}.grid-head{display:flex;align-items:end;justify-content:space-between;margin:22px 0 12px;gap:12px}.grid-head h2{margin:0;font-size:16px;letter-spacing:-.3px}.grid-head p{margin:5px 0 0;color:#858a7b;font-size:10px}.legend{display:flex;gap:12px;color:#8f9486;font-size:10px}.legend span{display:flex;align-items:center;gap:5px}.legend i{width:6px;height:6px;border-radius:50%;background:#a5e866}.legend .red{background:#ff7568}.matrix-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:13px}.tile{background:#171a15;border:1px solid #2b3026;border-radius:14px;overflow:hidden;min-width:0;transition:border-color .2s,transform .2s}.tile:hover{transform:translateY(-2px);border-color:#525a43}.tile.failed{border-color:#bd5449;box-shadow:0 0 0 1px #bd544933}.tile.passed{border-color:#3e6440}.tile.running{border-color:#a1bb61;box-shadow:0 0 0 1px #a1bb6125}.tile-top{padding:11px 12px 9px;display:flex;justify-content:space-between;align-items:center;gap:8px}.tile-title{min-width:0}.tile-title b{display:block;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tile-title small{display:block;color:#7f8577;font-size:9px;margin-top:4px}.status{border-radius:999px;padding:4px 7px;font-size:8px;letter-spacing:.7px;text-transform:uppercase;font-weight:850;background:#292d25;color:#a6ac9c;white-space:nowrap}.status.failed{background:#492320;color:#ff9b8e}.status.passed{background:#203822;color:#a3eb9c}.status.running{background:#353b28;color:#def08f}.screen{height:196px;background:#f8f8f5;position:relative;overflow:hidden}.screen img{width:100%;height:100%;object-fit:cover;object-position:top}.screen-empty{height:100%;display:grid;place-items:center;background:linear-gradient(145deg,#282d22,#1a1d17);color:#777e6b;font-size:10px}.screen-empty .mini{font-size:40px;display:block;text-align:center;filter:grayscale(.4);margin-bottom:9px}.mobile-mark{position:absolute;right:9px;top:9px;background:#111713c9;color:#d6ff83;border:1px solid #f4ffd829;border-radius:7px;padding:5px 7px;font-size:8px;font-weight:800}.tile-bottom{padding:11px 12px 13px}.failure{display:flex;gap:8px;align-items:flex-start;color:#ff968a;font-size:10px;line-height:1.5;margin:1px 0 9px}.failure .warning{font-size:13px}.flow-steps{display:flex;gap:5px;flex-wrap:wrap}.step{border:1px solid #30342b;border-radius:6px;padding:4px 6px;font-size:8px;color:#7f8578}.step.ok{color:#a7df91;border-color:#344b32}.step.bad{color:#ff9b8e;border-color:#62322c}.safe-bar{margin-top:18px;border:1px solid #32462d;background:#172018;border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:9px;color:#b5ed9c;font-size:10px}.safe-bar b{color:#d7ffca}.safe-icon{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;background:#2c482e;font-size:11px}.safe-bar small{color:#81917b;margin-left:auto;font-size:9px}.empty{grid-column:1/-1;background:#171a15;border:1px dashed #3c4134;border-radius:14px;padding:36px;text-align:center;color:#919787;font-size:12px}.empty b{display:block;color:#d8dfce;font-size:14px;margin-bottom:6px}.toast{position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:#373d2e;border:1px solid #778a4c;color:#f4ffd8;border-radius:10px;padding:11px 15px;font-size:11px;z-index:5;display:none;max-width:calc(100% - 32px)}.toast.show{display:block}.foot{color:#696e63;font-size:9px;padding:20px 2px 0;display:flex;justify-content:space-between;gap:10px}.foot a{color:#9ba38d;text-decoration:none}.error-box{margin:12px 0;background:#311d1a;border:1px solid #754039;border-radius:10px;color:#ffb1a6;padding:12px;font-size:11px;display:none}@media(max-width:980px){.matrix-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.screen{height:190px}}@media(max-width:640px){.shell{padding:0 14px 40px}.nav{height:62px}.nav-right{font-size:9px}.hero{display:block;padding:31px 0 22px}.hero-actions{justify-content:flex-start;margin-top:17px}.hero h1{font-size:37px}.stats{grid-template-columns:repeat(2,1fr);gap:8px}.stat{min-height:67px;padding:11px}.matrix-grid{grid-template-columns:1fr}.screen{height:210px}.grid-head{align-items:flex-start;flex-direction:column}.toolbar{padding:10px}.safe-bar{align-items:flex-start;line-height:1.5}.safe-bar small{margin-left:auto;text-align:right}.foot{display:block;line-height:1.8}.foot span{display:block}}
.matrix-grid.two-col{grid-template-columns:repeat(2,minmax(0,1fr))}.matrix-grid.three-col{grid-template-columns:repeat(3,minmax(0,1fr))}.matrix-grid.many{grid-template-columns:repeat(3,minmax(0,1fr));max-height:72vh;overflow-y:auto;align-items:start;padding-right:4px}@media(max-width:640px){.matrix-grid.two-col,.matrix-grid.three-col,.matrix-grid.many{grid-template-columns:1fr;max-height:none;overflow:visible}}
</style></head>
<body><div class="shell">
<header class="nav"><div class="brand"><div class="mark">▦</div><div>FlagMatrix <span>STUDIO</span></div></div><div class="nav-right"><i class="dot"></i><span id="connection">Engine ready</span><span class="tag">LOCAL PREVIEW</span></div></header>
<section class="hero"><div><div class="eyebrow">Feature flags, without blind spots</div><h1>Every version.<br>One clear view.</h1><p>Replay your checkout against real personas and flag values, side by side. Catch the combination your happy-path tests never see.</p></div><div class="hero-actions"><button class="btn" id="reset">Reset preview</button><button class="btn btn-primary" id="run">▶ &nbsp;Run Checkout Across All</button></div></section>
<section class="toolbar"><div class="control-left"><span class="label">Coverage</span><select class="select" id="strategy"><option value="auto">Smart Matrix · pairwise when needed</option><option value="exhaustive">Exhaustive · every combination</option><option value="pairwise">Pairwise · all 2-way pairs</option></select><span class="tag"><strong id="combos">18</strong> combinations</span><span class="tag"><strong id="tiles">—</strong> preview tiles</span></div><div class="control-right"><span class="label">Mobile tile</span><label class="switch"><input id="mobile" type="checkbox" checked><span class="slider"></span></label><span class="tag">390 × 844</span></div></section>
<section class="stats"><div class="stat"><small>Flag dimensions</small><strong id="stat-dims">3</strong></div><div class="stat"><small>Coverage plan</small><strong id="stat-plan">Ready</strong></div><div class="stat"><small>Checkout flows</small><strong>3 variants</strong></div><div class="stat"><small>Experiment safety</small><strong class="safe" id="stat-safe">✓ Protected</strong></div></section>
<div class="error-box" id="error"></div>
<section class="grid-head"><div><h2 id="grid-title">Crave checkout matrix</h2><p id="grid-subtitle">A live preview of persona × checkout × server-rendered delivery config</p></div><div class="legend"><span><i></i>Passed</span><span><i class="red"></i>Needs attention</span></div></section>
<section class="matrix-grid" id="matrix-grid"></section>
<div class="safe-bar"><span class="safe-icon">✓</span><span><b>Experiment-Safe</b> · <span id="blocked">0</span> event batches blocked · <b>0 QA writes</b></span><small>Transient preview identities · experiment metadata stripped</small></div>
<footer class="foot"><span>FlagMatrix · Built for teams who ship flags, not surprises.</span><span><a href="${escapeHtml(process.env.CRAVE_PUBLIC_URL ?? "http://localhost:3000")}" target="_blank" rel="noreferrer">Open Crave demo ↗</a> &nbsp;·&nbsp; <a href="${escapeHtml(process.env.FLAGSMITH_PUBLIC_URL ?? "http://localhost:8000")}" target="_blank" rel="noreferrer">Flagsmith ↗</a></span></footer>
</div><div class="toast" id="toast"></div>
<script id="matrix-data" type="application/json">${escapedMatrix}</script>
<script>
const matrix=JSON.parse(document.getElementById("matrix-data").textContent);
const grid=document.getElementById("matrix-grid");const runButton=document.getElementById("run");const errorBox=document.getElementById("error");let lastReport=null;
document.getElementById("combos").textContent=String(matrix.dimensions.reduce((n,d)=>n*d.values.length,1));document.getElementById("stat-dims").textContent=String(matrix.dimensions.length);
function previewSlots(){const persona=matrix.dimensions.find(d=>d.kind==="persona");const flags=matrix.dimensions.filter(d=>d.kind==="flag");const checkout=flags.find(d=>d.id==="checkout_flow");const eta=flags.find(d=>d.id==="delivery_eta");const values=[];for(const p of persona.values)for(const f of checkout.values){const e=eta.values.find(v=>v.id===(p.id==="free_metro"?"metro_express":"standard"))||eta.values[0];values.push({persona:p.label,flow:f.label,eta:e.label,free:p.id==="free_metro",mobile:false,status:"queued"});}return values.slice(0,6);}
function draw(slots,report){grid.innerHTML="";if(!slots.length){grid.innerHTML='<div class="empty"><b>No preview tiles yet</b>Run the matrix to see your combinations.</div>';return;}for(const slot of slots){const result=report?.results?.find(r=>r.slotId===slot.id);const failed=slot.status==="failed"||result?.status==="failed"||result?.status==="error";const passed=slot.status==="passed"||result?.status==="passed";const steps=result?.steps||[];const screenshot=result?.finalScreenshot;const title=slot.label||[slot.persona,slot.flow,slot.eta].filter(Boolean).join(" · ");const status=failed?"Needs attention":passed?"Passed":slot.status==="running"?"Running":"Ready";const chips=steps.length?steps.map(s=>'<span class="step '+(s.status==="passed"?"ok":s.status==="failed"?"bad":"")+'">'+esc(s.label||s.action)+'</span>').join(""):'<span class="step">Menu SSR</span><span class="step">Cart</span><span class="step">Checkout</span><span class="step">Order assertion</span>';const failure=result?.failure?.caption||slot.failure?.caption;const tile=document.createElement("article");tile.className="tile "+(failed?"failed":passed?"passed":slot.status==="running"?"running":"");tile.innerHTML='<div class="tile-top"><div class="tile-title"><b>'+esc(title)+'</b><small>'+esc(slot.viewport?.label||slot.eta||"Desktop · 1280 × 800")+'</small></div><span class="status '+(failed?"failed":passed?"passed":slot.status==="running"?"running":"")+'">'+status+'</span></div><div class="screen">'+(screenshot?'<img loading="lazy" src="'+esc(screenshot)+'" alt="Screenshot for '+esc(title)+'">':'<div class="screen-empty"><div><span class="mini">🍔</span>Run the flow to render this isolated preview</div></div>')+(slot.viewport?.isMobile||slot.mobile?'<span class="mobile-mark">390 × 844 · MOBILE</span>':"")+'</div><div class="tile-bottom">'+(failure?'<div class="failure"><span class="warning">⚠</span><span>'+esc(failure)+'</span></div>':"")+'<div class="flow-steps">'+chips+'</div></div>';grid.append(tile);}}
function esc(value){return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
new MutationObserver(()=>{const count=grid.children.length;grid.classList.toggle("two-col",count>=2&&count<=4);grid.classList.toggle("three-col",count>=5&&count<=9);grid.classList.toggle("many",count>=10);}).observe(grid,{childList:true});
function showError(message){errorBox.textContent=message;errorBox.style.display="block";}function clearError(){errorBox.textContent="";errorBox.style.display="none";}
async function connect(){try{const response=await fetch("/api/state");if(!response.ok)throw new Error("Runner unavailable");document.getElementById("connection").textContent="Runner connected";}catch{document.getElementById("connection").textContent="Engine unavailable";}}
document.getElementById("run").addEventListener("click",async()=>{clearError();runButton.disabled=true;runButton.textContent="◌  Starting isolated previews…";document.getElementById("stat-plan").textContent="Running";document.getElementById("grid-title").textContent="Running checkout flow";document.getElementById("grid-subtitle").textContent="Each tile runs in its own browser context · max 4 workers";draw(previewSlots());const toRun=structuredClone(matrix);toRun.strategy.mode=document.getElementById("strategy").value;if(!document.getElementById("mobile").checked)toRun.extraTiles=[];try{const response=await fetch("/api/run",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({matrix:toRun,flowId:"checkout"})});const body=await response.json();if(!response.ok)throw new Error(body.message||body.error||"Runner failed");lastReport=body.report||body;document.getElementById("grid-title").textContent=lastReport.plan.matrixName+" · "+lastReport.plan.strategy+" coverage";document.getElementById("grid-subtitle").textContent=lastReport.plan.totalCombinations+" possible combinations · "+lastReport.plan.slots.length+" isolated tiles rendered";document.getElementById("tiles").textContent=String(lastReport.plan.slots.length);document.getElementById("stat-plan").textContent=lastReport.plan.strategy==="pairwise"?"Smart Matrix":"Exhaustive";document.getElementById("stat-safe").textContent=lastReport.quarantine.writesForwarded===0?"✓ Protected":"! Review writes";document.getElementById("stat-safe").className=lastReport.quarantine.writesForwarded===0?"safe":"danger";document.getElementById("blocked").textContent=String(lastReport.quarantine.eventBatchesBlocked);draw(lastReport.plan.slots.map(slot=>({...slot,status:lastReport.results.find(r=>r.slotId===slot.id)?.status||"queued"})),lastReport);const issues=lastReport.summary.failed+lastReport.summary.errored;if(issues)toast("Found "+issues+" issue"+(issues===1?"":"s")+" across checkout previews · inspect red tiles");else toast("All "+lastReport.summary.passed+" checkout previews passed");}catch(error){showError((error instanceof Error?error.message:String(error))+" — ensure Docker Compose is running and Chromium is installed.");document.getElementById("stat-plan").textContent="Unavailable";draw(previewSlots());}finally{runButton.disabled=false;runButton.textContent="▶  Run Checkout Across All";}});
document.getElementById("reset").addEventListener("click",()=>{lastReport=null;document.getElementById("stat-plan").textContent="Ready";document.getElementById("stat-safe").textContent="✓ Protected";document.getElementById("stat-safe").className="safe";document.getElementById("blocked").textContent="0";document.getElementById("tiles").textContent="—";document.getElementById("grid-title").textContent="Crave checkout matrix";document.getElementById("grid-subtitle").textContent="A live preview of persona × checkout × server-rendered delivery config";clearError();draw(previewSlots());toast("Preview reset");});
function toast(text){const node=document.getElementById("toast");node.textContent=text;node.classList.add("show");setTimeout(()=>node.classList.remove("show"),3600);}
draw(previewSlots());connect();
</script></body></html>`;
}

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 5_000_000) throw new Error("request body too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function send(res, status, body, contentType) {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
