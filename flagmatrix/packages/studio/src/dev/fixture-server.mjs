#!/usr/bin/env node
/**
 * Dev-only: run the real Studio (UI + API) against a fake Flagsmith admin API and a fake engine that replays a
 * canned run, so the UI can be developed and screenshotted without Flagsmith, the shim or a browser farm.
 *
 *   node src/dev/fixture-server.mjs [--scenario app|fresh|unreachable|unauthorized|connected] [--port 4010]
 *
 * Scenarios: fresh (no admin token), unreachable (Flagsmith address is wrong), unauthorized (bad token),
 * connected (token works, no apps yet), app (default: two apps, history, a canned run with one failure).
 * Screenshots in the canned run are fake-shop pages rendered with Playwright's Chromium.
 */
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStudio } from "../server.js";
import { FakeEngine, MemoryHistory, buildReport, fakeConfig, fakeLib, localPlan, sampleCatalog, sampleFlow, sampleMatrix, startFakeFlagsmith } from "./fakes.js";

// ---- the fake shop that gets screenshotted ----------------------------------------------------------

/** Where the covering "upsell bar" sits, in viewport pixels, per screen size. */
export const COVER_BOX = { desktop: { x: 740, y: 612, width: 480, height: 104 }, mobile: { x: 0, y: 664, width: 390, height: 120 } };

function shopHtml({ stage, variant, mobile, covered }) {
  const W = mobile ? 390 : 1280, H = mobile ? 844 : 800;
  const cart = stage === "home" ? 0 : 1;
  const pay = { x: mobile ? 20 : 760, y: mobile ? 716 : 640, w: mobile ? 350 : 440 };
  const box = mobile ? COVER_BOX.mobile : COVER_BOX.desktop;
  const product = (n, name, price, color) => `<div class="p"><div class="img" style="background:${color}"></div><b>${name}</b><span>${price}</span><button>${stage === "home" && n === 0 ? "Add to cart" : "Add"}</button></div>`;
  const home = `<div class="grid">${product(0, "Oat latte", "$4.50", "#e8d9c4")}${product(1, "Almond croissant", "$3.80", "#f0e2b6")}${product(2, "Cold brew", "$4.20", "#c9d6d0")}${mobile ? "" : product(3, "Lemon tart", "$4.00", "#f3d7c9")}</div>`;
  const variantTitle = { classic: "Checkout", express_sheet: "Express checkout", split_pay: "Pay in two parts" }[variant] ?? "Checkout";
  const checkout = `<div class="co"><div class="sum"><h2>Your order</h2><p>1 × Oat latte <i>$4.50</i></p><p>Delivery <i>$1.00</i></p><p class="t">Total <i>$5.50</i></p></div>
    <div class="payp ${variant}"><h2>${variantTitle}</h2>${variant === "split_pay" ? `<div class="two"><div>Today<br><b>$2.75</b></div><div>In 2 weeks<br><b>$2.75</b></div></div>` : variant === "express_sheet" ? `<div class="wallet">Pay with saved card ending 4242</div>` : `<div class="field"></div><div class="field"></div>`}</div>
    <button class="place" data-testid="place-order">Place order</button></div>`;
  const done = `<div class="done"><div class="ok">&#10003;</div><h1>Order confirmed</h1><p>Your oat latte is on its way. Order #4821</p></div>`;
  const bar = covered ? `<div class="bar"><b>Earn double points</b><span>Join Acme Club for free</span><u>Join now</u></div>` : "";
  const body = stage === "home" ? home : stage === "done" ? done : checkout;
  return `<!doctype html><meta charset=utf-8><style>
  *{box-sizing:border-box}body{margin:0;width:${W}px;height:${H}px;overflow:hidden;font:${mobile ? 15 : 16}px/1.4 system-ui,sans-serif;background:#faf8f4;color:#2a2622;position:relative}
  header{height:${mobile ? 56 : 64}px;display:flex;align-items:center;justify-content:space-between;padding:0 ${mobile ? 16 : 40}px;border-bottom:1px solid #e6dfd3;background:#fff;font-weight:700;font-size:${mobile ? 17 : 20}px}
  header em{font-style:normal;font-weight:600;font-size:14px;background:#2a2622;color:#fff;border-radius:99px;padding:3px 12px}
  .grid{display:grid;grid-template-columns:repeat(${mobile ? 2 : 4},1fr);gap:${mobile ? 12 : 24}px;padding:${mobile ? 16 : 40}px}
  .p{background:#fff;border:1px solid #e6dfd3;border-radius:10px;padding:12px;display:grid;gap:6px}.img{height:${mobile ? 90 : 170}px;border-radius:6px}
  .p span{color:#6b6258}.p button{border:0;background:#c2410c;color:#fff;border-radius:6px;padding:9px;font-weight:600;font-size:14px}
  .co{padding:${mobile ? 16 : 40}px;display:grid;grid-template-columns:${mobile ? "1fr" : "1fr 1fr"};gap:${mobile ? 14 : 40}px}
  .sum,.payp{background:#fff;border:1px solid #e6dfd3;border-radius:10px;padding:20px}h2{margin:0 0 12px;font-size:${mobile ? 17 : 20}px}
  .sum p{display:flex;justify-content:space-between;margin:8px 0}.sum i{font-style:normal}.t{font-weight:700;border-top:1px solid #e6dfd3;padding-top:10px}
  .field{height:42px;border:1px solid #d6cdbf;border-radius:6px;margin-bottom:10px;background:#fdfcfa}.wallet{padding:14px;border:1px solid #d6cdbf;border-radius:8px;background:#f3efe7}
  .payp.express_sheet{box-shadow:0 -8px 24px rgba(0,0,0,.12);border-radius:16px 16px 10px 10px}.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}.two div{padding:12px;background:#f3efe7;border-radius:8px}
  .place{position:absolute;left:${pay.x}px;top:${pay.y}px;width:${pay.w}px;height:52px;border:0;border-radius:8px;background:#c2410c;color:#fff;font-weight:700;font-size:17px}
  .bar{position:absolute;left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px;background:#1f3a5f;color:#fff;border-radius:${mobile ? 0 : 10}px;padding:16px 20px;display:grid;align-content:center;gap:2px;box-shadow:0 4px 18px rgba(0,0,0,.3)}.bar span{opacity:.85;font-size:14px}.bar u{font-weight:700;text-underline-offset:3px}
  .done{display:grid;place-items:center;text-align:center;padding-top:${mobile ? 120 : 130}px}.ok{width:72px;height:72px;border-radius:50%;background:#2f7d4f;color:#fff;font-size:40px;display:grid;place-items:center}
  </style><header><span>Acme Shop</span><em>Cart ${cart}</em></header>${body}${bar}`;
}

/** Renders fake-shop JPEGs on demand (cached). Returns { shots(slot, index, failed), close() }. */
export async function createShopShots({ browser } = {}) {
  let own = null;
  let b = browser;
  const cache = new Map();
  const getBrowser = async () => {
    if (b) return b;
    const { chromium } = await import("playwright");
    b = own = await chromium.launch({ executablePath: process.env.FLAGMATRIX_CHROMIUM_PATH ?? "/opt/pw-browsers/chromium", args: ["--no-sandbox"] });
    return b;
  };
  return {
    async shots(slot, index, failed) {
      const mobile = Boolean(slot?.viewport?.isMobile);
      const variant = slot?.picks?.checkout_flow ?? "classic";
      const stage = index <= 1 ? "home" : index === 4 ? "done" : "checkout";
      const covered = Boolean(failed && index === 3);
      const key = [mobile, variant, stage, covered].join("|");
      if (cache.has(key)) return cache.get(key);
      const page = await (await getBrowser()).newPage({ viewport: { width: mobile ? 390 : 1280, height: mobile ? 844 : 800 } });
      await page.setContent(shopHtml({ stage, variant, mobile, covered }));
      const buf = await page.screenshot({ type: "jpeg", quality: 62 });
      await page.close();
      cache.set(key, buf);
      return buf;
    },
    close: async () => { await own?.close(); },
  };
}

// ---- the fixture -----------------------------------------------------------------------------------------

export async function startFixture({ scenario = "app", port = 0, stepDelayMs = 0, browser } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "fm-fixture-"));
  const flagsmith = await startFakeFlagsmith({ token: "fixture-token", catalog: sampleCatalog() });
  const shop = await createShopShots({ browser });
  const engine = new FakeEngine({
    delayMs: 30, stepDelayMs, shots: shop.shots, artifactsDir: path.join(dataDir, "artifacts"),
    box: (slot) => slot.viewport.isMobile ? COVER_BOX.mobile : COVER_BOX.desktop,
  });
  const history = new MemoryHistory();

  const apiUrl = scenario === "unreachable" ? "http://flagsmith.internal:8000/api/v1" : flagsmith.url;
  const token = scenario === "fresh" ? undefined : scenario === "unauthorized" ? "expired-token" : "fixture-token";
  if (scenario === "unreachable") {
    // an address nothing answers on, fast
    const dead = (await import("node:net")).createServer(); await new Promise((r) => dead.listen(0, "127.0.0.1", r)); const p = dead.address().port; dead.close();
    var deadUrl = `http://127.0.0.1:${p}/api/v1`;
  }

  if (scenario === "app") {
    const flagsmithRef = { projectId: 10, projectName: "Acme Shop", environmentId: 7, environmentName: "Development", environmentKey: "CLIENTKEY123", browserApiUrl: "http://localhost:8000/api/v1" };
    await mkdir(path.join(dataDir, "matrices"), { recursive: true });
    await writeFile(path.join(dataDir, "apps.json"), JSON.stringify([
      { id: "acme-shop", name: "Acme Shop", url: "http://shop:3000", publicUrl: "http://localhost:3000", integration: "server", flagsmith: flagsmithRef, generate: { features: [], mobile: true }, flows: [sampleFlow()] },
      { id: "acme-blog", name: "Acme Blog", url: "http://blog:3001", integration: "browser", flagsmith: { ...flagsmithRef, projectName: "Acme Blog" }, generate: { features: [], mobile: true }, flows: [] },
    ]));
    await writeFile(path.join(dataDir, "matrices", "acme-shop.json"), JSON.stringify(sampleMatrix({ appUrl: "http://shop:3000" })));
  }

  // A stand-in for the safe shim (only its health endpoint), so the Studio shows "shim running".
  const shim = createServer((req, res) => { res.writeHead(req.url?.includes("health") ? 200 : 404); res.end("{}"); });
  await new Promise((r) => shim.listen(0, "127.0.0.1", r));
  const config = fakeConfig({ apiUrl: deadUrl ?? apiUrl, token, dataDir, publicUrl: "http://flagmatrix:4000" });
  config.shimUrl = scenario === "unreachable" ? "http://127.0.0.1:1" : `http://127.0.0.1:${shim.address().port}`;
  config.studio.port = port;
  const server = createStudio({ config, lib: fakeLib(), engine, history, debounceMs: 200 });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;

  if (scenario === "app") { // two earlier runs so the history has something in it
    const matrix = sampleMatrix({ appUrl: "http://shop:3000" });
    const day = 86_400_000;
    for (const [daysAgo, fails] of [[3, false], [1, true]]) {
      const runId = `old${daysAgo}`;
      const report = buildReport(localPlan(matrix, runId), { runId, startedAt: new Date(Date.now() - daysAgo * day).toISOString(), failWhen: fails ? undefined : () => false, box: COVER_BOX.desktop });
      report.finishedAt = new Date(Date.now() - daysAgo * day + 40_000).toISOString();
      await history.save("acme-shop", report);
    }
  }
  return {
    url, dataDir, engine, history, flagsmith, scenario,
    async close() { engine.release(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); await flagsmith.close(); shim.closeAllConnections?.(); shim.close(); await shop.close(); },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
  const f = await startFixture({ scenario: arg("scenario", "app"), port: Number(arg("port", 4010)), stepDelayMs: 400 });
  console.log(`FlagMatrix fixture (${f.scenario}) at ${f.url}   data: ${f.dataDir}`);
}
