// Pulse: a browser-only SaaS billing page. A tiny static server that serves the
// page, the Flagsmith browser SDK bundle, and injects the environment key and
// the browser-facing Flagsmith URL. All flag evaluation happens in the browser.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3001);
const apiUrl = withSlash(process.env.FLAGSMITH_BROWSER_API_URL ?? "http://localhost:8000/api/v1/");
const sdkBundlePath = require.resolve("@flagsmith/flagsmith");

const STATIC = {
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
};

async function environmentKey() {
  if (process.env.FLAGSMITH_ENVIRONMENT_KEY) return process.env.FLAGSMITH_ENVIRONMENT_KEY;
  try {
    return JSON.parse(await readFile(process.env.PULSE_SEED_FILE ?? "/seed/pulse.json", "utf8")).environmentKey ?? "";
  } catch {
    return "";
  }
}

createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  try {
    if (pathname === "/health") return send(res, 200, "ok", "text/plain");
    if (pathname === "/") {
      const config = { environmentID: await environmentKey(), api: apiUrl };
      const html = (await readFile(path.join(here, "public/index.html"), "utf8"))
        .replace("__PULSE_CONFIG__", JSON.stringify(config).replace(/</g, "\\u003c"));
      return send(res, 200, html, "text/html; charset=utf-8", { "cache-control": "no-store" });
    }
    if (pathname === "/vendor/flagsmith.js") return send(res, 200, await readFile(sdkBundlePath), "text/javascript; charset=utf-8");
    if (STATIC[pathname]) {
      const [file, type] = STATIC[pathname];
      return send(res, 200, await readFile(path.join(here, "public", file)), type, { "cache-control": "no-store" });
    }
    return send(res, 404, "Not found", "text/plain");
  } catch (error) {
    return send(res, 500, String(error), "text/plain");
  }
}).listen(port, "0.0.0.0", () => console.log(`Pulse listening on ${port}`));

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, { "content-type": type, ...extra });
  res.end(body);
}

function withSlash(url) {
  return url.endsWith("/") ? url : `${url}/`;
}
