import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { WebSocketServer } from "ws";
import { RunnerEngine } from "./engine.js";

const port = Number(process.env.PORT ?? 4002);
const engine = new RunnerEngine();
const sockets = new WebSocketServer({ noServer: true });

engine.on("event", (event) => {
  const message = JSON.stringify(event);
  for (const socket of sockets.clients) if (socket.readyState === 1) socket.send(message);
});

const server = createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  if (url.pathname === "/api/state" && req.method === "GET") {
    const state = engine.state();
    return send(res, 200, { ...state, report: state.lastReport, connectedClients: sockets.clients.size });
  }
  if (url.pathname.startsWith("/artifacts/") && req.method === "GET") {
    try {
      const relative = decodeURIComponent(url.pathname.slice("/artifacts/".length));
      if (!/^[^/]+\/slot_\d+\/\d+\.jpg$/.test(relative)) return send(res, 404, { error: "not_found" });
      const filename = path.resolve(engine.artifactsDir, relative);
      const root = path.resolve(engine.artifactsDir) + path.sep;
      if (!filename.startsWith(root)) return send(res, 404, { error: "not_found" });
      const image = await readFile(filename);
      res.statusCode = 200;
      res.setHeader("content-type", "image/jpeg");
      res.setHeader("cache-control", "public, max-age=3600");
      return res.end(image);
    } catch {
      return send(res, 404, { error: "not_found" });
    }
  }
  if (url.pathname === "/api/run" && req.method === "POST") {
    const state = engine.state();
    if (state.running || state.queueLength > 0) {
      return send(res, 429, { error: "runner_busy", message: "A matrix run is already in progress. Retry when it finishes." });
    }
    try {
      const body = await readJson(req);
      const matrix = body.matrix ?? await readConfiguredMatrix();
      const report = await engine.run(matrix, typeof body.flowId === "string" ? body.flowId : undefined);
      return send(res, 200, { ...report, report });
    } catch (error) {
      return send(res, 503, { error: "run_failed", message: error instanceof Error ? error.message : String(error) });
    }
  }
  return send(res, 404, { error: "not_found" });
});

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  if (url.pathname !== "/ws" && url.pathname !== "/api/events") {
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(req, socket, head, (client) => sockets.emit("connection", client, req));
});

server.listen(port, "0.0.0.0", () => console.log(`FlagMatrix runner listening on ${port}; shim ${engine.shimUrl}`));

function cors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (typeof origin === "string") {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
  }
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  res.setHeader("access-control-allow-headers", req.headers["access-control-request-headers"] ?? "content-type");
}

async function readConfiguredMatrix(): Promise<unknown> {
  const filename = path.resolve(process.env.MATRIX_PATH ?? "matrix.json");
  return JSON.parse(await readFile(filename, "utf8")) as unknown;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buffer);
    length += buffer.length;
    if (length > 5_000_000) throw new Error("request body too large");
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("request body must be an object");
  return value as Record<string, unknown>;
}
