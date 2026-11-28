import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomInt, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PERSONA, PERSONAS, SLOT_COOKIE, evaluateFlags, identityFor, resolveEnvironmentKey } from "./flags.js";
import { requestQuote } from "./pricing.js";
import { renderPage } from "./render.js";

const require = createRequire(import.meta.url);
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const port = Number(process.env.PORT ?? 3000);
// Browser-facing Flagsmith URL. FlagMatrix's runner reroutes it to the Safe Shim inside preview
// tiles; ordinary visitors talk to Flagsmith directly. No FlagMatrix code runs in the browser.
const browserApiUrl = withSlash(process.env.FLAGSMITH_BROWSER_API_URL ?? "http://localhost:8000/api/v1/");
const browserEventsUrl = withSlash(process.env.FLAGSMITH_BROWSER_EVENTS_URL ?? browserApiUrl.replace(/v1\/$/, ""));
const sdkBundlePath = require.resolve("@flagsmith/flagsmith");
const STATIC = { "/static/styles.css": ["styles.css", "text/css; charset=utf-8"], "/static/app.js": ["app.js", "text/javascript; charset=utf-8"] };
const IMAGE_RE = /^\/static\/images\/([a-z0-9-]+\.jpg)$/;

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, "ok", "text/plain");
    if (req.method === "GET" && url.pathname === "/") return await home(req, res, url);
    if (req.method === "GET" && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      return send(res, 200, await readFile(path.join(publicDir, file)), type);
    }
    const imgMatch = req.method === "GET" ? IMAGE_RE.exec(url.pathname) : null;
    if (imgMatch) {
      const data = await readFile(path.join(publicDir, "images", imgMatch[1])).catch(() => null);
      if (!data) return send(res, 404, "Not found", "text/plain");
      return send(res, 200, data, "image/jpeg", "public, max-age=86400");
    }
    if (req.method === "GET" && url.pathname === "/vendor/flagsmith.js") {
      return send(res, 200, await readFile(sdkBundlePath), "text/javascript; charset=utf-8");
    }
    if (req.method === "POST" && url.pathname === "/api/quote") return await quote(req, res);
    if (req.method === "POST" && url.pathname === "/api/order") return await order(req, res);
    return send(res, 404, "Not found", "text/plain");
  } catch (error) {
    console.error("[crave-web] unhandled", error);
    return send(res, 500, { error: "internal", message: "Something went wrong" }, "application/json");
  }
});

server.listen(port, "0.0.0.0", () => console.log(`crave-web listening on ${port}`));

function session(req) {
  const cookies = parseCookies(req.headers.cookie);
  const setCookies = [];
  let userId = cookies.crave_uid;
  if (!userId) {
    userId = `crave-${randomUUID().slice(0, 8)}`;
    setCookies.push(`crave_uid=${userId}; Path=/; SameSite=Lax; Max-Age=31536000`);
  }
  return { cookies, userId, slot: cookies[SLOT_COOKIE] ?? null, personaId: PERSONAS[cookies.crave_persona] ? cookies.crave_persona : DEFAULT_PERSONA, setCookies };
}

async function home(req, res, url) {
  const s = session(req);
  const requested = url.searchParams.get("persona");
  if (requested && PERSONAS[requested]) {
    s.personaId = requested;
    s.setCookies.push(`crave_persona=${requested}; Path=/; SameSite=Lax; Max-Age=31536000`);
  }
  if (s.setCookies.length) res.setHeader("set-cookie", s.setCookies);
  const config = await evaluateFlags({ slot: s.slot, userId: s.userId, personaId: s.personaId });
  // Delivery time and fee come from crave-pricing (server-side flags, Java SDK): ask for an empty cart.
  const priced = await requestQuote({ identity: config.identifier, traits: config.traits, checkoutFlow: config.checkoutFlow, cart: [] });
  const eta = priced.ok ? { etaMins: priced.quote.etaMins, etaLabel: priced.quote.etaLabel, deliveryFee: priced.quote.deliveryFee } : null;
  const clientConfig = { environmentID: resolveEnvironmentKey(), api: browserApiUrl, eventsApiUrl: browserEventsUrl, identity: config.identifier, traits: config.traits };
  return send(res, 200, renderPage({ config, eta, clientConfig }), "text/html; charset=utf-8");
}

// The browser asks crave-web for prices; crave-web forwards the request's identity to crave-pricing.
async function priceCart(req, body) {
  const s = session(req);
  const config = await evaluateFlags({ slot: s.slot, userId: s.userId, personaId: s.personaId });
  const cart = Array.isArray(body.cart) ? body.cart.slice(0, 50).map((l) => ({ id: String(l.id), name: String(l.name ?? ""), price: Number(l.price), qty: Number(l.qty) })) : [];
  return requestQuote({ identity: identityFor({ slot: s.slot, userId: s.userId }), traits: config.traits, checkoutFlow: config.checkoutFlow, cart });
}

async function quote(req, res) {
  const result = await priceCart(req, await readJson(req));
  if (result.ok) return send(res, 200, result.quote, "application/json");
  console.warn(`[crave-web] quote failed (${result.status} ${result.error}): ${result.message}`);
  return send(res, result.status === 422 ? 422 : 502, { error: result.error, message: result.message }, "application/json");
}

const ORDER_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

function makeOrderId(length = 6) {
  let id = "";
  for (let i = 0; i < length; i++) id += ORDER_ALPHABET[randomInt(ORDER_ALPHABET.length)];
  return id;
}

async function order(req, res) {
  const result = await priceCart(req, await readJson(req));
  if (!result.ok) {
    console.warn(`[crave-web] order refused (${result.status} ${result.error}): ${result.message}`);
    return send(res, result.status === 422 ? 422 : 502, { error: result.error, message: result.message }, "application/json");
  }
  if (!result.quote.total) return send(res, 400, { error: "empty_cart", message: "Your cart is empty" }, "application/json");
  const orderId = makeOrderId();
  return send(res, 201, { ok: true, orderId, total: result.quote.total, etaMins: result.quote.etaMins }, "application/json");
}

function withSlash(value) {
  return value.endsWith("/") ? value : `${value}/`;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return {}; }
}

function parseCookies(header = "") {
  const cookies = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key) cookies[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function send(res, status, body, contentType, cacheControl = "no-store") {
  res.writeHead(status, { "content-type": contentType, "cache-control": cacheControl, "x-content-type-options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
