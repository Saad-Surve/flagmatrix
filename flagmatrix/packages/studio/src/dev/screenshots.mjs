#!/usr/bin/env node
/**
 * Dev-only: drive the Studio against the fixture and save PNG screenshots of every state
 * (desktop 1440x900 and mobile 390x844) into packages/studio/screenshots/.
 * Chromium comes from FLAGMATRIX_CHROMIUM_PATH (default /opt/pw-browsers/chromium).
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startFixture } from "./fixture-server.mjs";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../screenshots");
await mkdir(OUT, { recursive: true });
const only = process.argv[2]; // optional filter, e.g. "desktop" or "mobile"
const SIZES = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const browser = await chromium.launch({ executablePath: process.env.FLAGMATRIX_CHROMIUM_PATH ?? "/opt/pw-browsers/chromium", args: ["--no-sandbox"] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function scenario(name, size, fn, opts = {}) {
  if (only && only !== size) return;
  const f = await startFixture({ scenario: name, browser, ...opts });
  const context = await browser.newContext({ viewport: SIZES[size] });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error(`[${name}/${size}] page error:`, e.message));
  page.on("console", (m) => { if (m.type() === "error") console.error(`[${name}/${size}] console:`, m.text()); });
  const shoot = async (file, { full = false } = {}) => {
    await sleep(250);
    await page.screenshot({ path: path.join(OUT, `${file}-${size}.png`), fullPage: full });
    console.log("saved", `${file}-${size}.png`);
  };
  try { await fn({ f, page, shoot, size }); }
  finally { await context.close(); await f.close(); }
}

const waitText = (page, text) => page.getByText(text, { exact: false }).first().waitFor({ timeout: 8000 });

for (const size of ["desktop", "mobile"]) {
  await scenario("fresh", size, async ({ f, page, shoot }) => {
    await page.goto(f.url); await waitText(page, "needs a Flagsmith admin token");
    await shoot("01-fresh-install-missing-token", { full: true });
  });
  await scenario("unreachable", size, async ({ f, page, shoot }) => {
    await page.goto(f.url); await waitText(page, "Can't reach Flagsmith");
    await shoot("02-flagsmith-unreachable", { full: true });
  });
  await scenario("unauthorized", size, async ({ f, page, shoot }) => {
    await page.goto(f.url); await waitText(page, "rejected the token");
    await shoot("02b-flagsmith-unauthorized");
  });

  // The whole first-run journey, ending in a live run.
  await scenario("connected", size, async ({ f, page, shoot }) => {
    await page.goto(f.url); await waitText(page, "Connected to Flagsmith");
    await shoot("03-connected");
    await page.getByRole("button", { name: "Continue" }).click();
    await waitText(page, "Flagsmith project");
    await shoot("04-pick-project");
    await page.getByLabel("Acme Shop").check();
    await waitText(page, "Client key CLIENTKEY123");
    await page.getByLabel(/Development/).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.locator("#app-url").fill("http://shop:3000");
    await page.getByLabel("On the server").check();
    await shoot("06-app-url", { full: true });
    await page.getByRole("button", { name: "Create app and continue" }).click();
    await waitText(page, "What should a visitor do");
    // fill in a real flow
    const rows = [["Open page", "/", ""], ["Click", "add-to-cart-0", "Add to cart"], ["Click", "open-checkout", "Checkout"], ["Click", "place-order", "Place order"], ["Check it is visible", "order-confirmed", "Order confirmed"]];
    await page.locator("select.f-type").first().selectOption({ label: "Open page" });
    for (let i = 0; i < rows.length; i++) {
      if (i >= 2) await page.getByRole("button", { name: "Add a step" }).click();
      if (i === 1) { /* second default row already exists */ }
      const row = page.locator(".step-row").nth(i);
      await row.locator("select").selectOption({ label: rows[i][0] });
      await page.locator(".step-row").nth(i).locator(".f-a").fill(rows[i][1]);
      await page.locator(".step-row").nth(i).locator(".f-label").fill(rows[i][2]);
    }
    await shoot("07-flow-builder", { full: true });
    await page.getByRole("button", { name: "Save flow and review versions" }).click();
    await waitText(page, "Review what will be tested");
    await shoot("08-matrix-review", { full: true });
    await page.getByRole("button", { name: /^Run \d+ versions$/ }).click();
    await page.locator(".m-cell-state.pass").nth(2).waitFor({ timeout: 15000 });
    await shoot("09-run-in-progress", { full: true });
    await page.getByRole("button", { name: "Run again" }).waitFor({ timeout: 15000 });
    await sleep(400);
    await shoot("10-run-finished-with-failure", { full: true });
    await page.locator(".m-cell.is-fail").first().click();
    await page.locator(".drawer .big-shot img").waitFor();
    await sleep(500);
    await shoot("11-failure-drawer");
    await page.locator(".drawer").evaluate((el) => (el.scrollTop = 99999));
    await shoot("11b-failure-drawer-bottom");
  }, { stepDelayMs: 420 });

  await scenario("app", size, async ({ f, page, shoot }) => {
    await page.goto(f.url); await waitText(page, "Latest run:");
    await shoot("12-app-home", { full: true });
    await page.goto(`${f.url}/#/app/acme-shop/history`); await waitText(page, "Run history");
    await shoot("13-history");
    await page.goto(`${f.url}/#/app/acme-blog`); await waitText(page, "Next: describe what a visitor does");
    await shoot("14-app-needs-flow");
    await page.goto(`${f.url}/#/app/acme-shop/run/old1`); await page.getByRole("button", { name: "Run again" }).waitFor();
    await shoot("15-saved-run", { full: true });
  });
}
await browser.close();
