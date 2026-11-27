import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import path from "node:path";
import {
  CORS_ALLOW_HEADERS,
  decodePreviewIdentity,
  emptyQuarantineStats,
  isEventRequestPath,
  mergeTraits,
  Plan,
  SHIM_HEALTH_PATH,
  SHIM_PLAN_PATH,
  SHIM_STATS_PATH,
  SLOT_HEADER,
  UNKNOWN_SLOT_STATUS,
  type Plan as PlanType,
  type QuarantineStats,
  type ShimStats,
  type TraitValue,
} from "@flagmatrix/contracts";

const port = Number(process.env.PORT ?? 4001);
const defaultUpstreamBase = process.env.FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1";

class SafeShim {
  private activePlan: PlanType | null = null;
  private total: QuarantineStats = emptyQuarantineStats();
  private perSlot: Record<string, QuarantineStats> = {};
  private unknownSlotRejected = 0;
  private planRegisteredAt: string | null = null;

  constructor(private readonly upstreamBase: string) {}

  stats(): ShimStats {
    return {
      runId: this.activePlan?.runId ?? null,
      total: { ...this.total },
      perSlot: Object.fromEntries(Object.entries(this.perSlot).map(([id, value]) => [id, { ...value }])),
      unknownSlotRejected: this.unknownSlotRejected,
      planRegisteredAt: this.planRegisteredAt,
    };
  }

  setPlan(input: unknown): PlanType {
    const plan = Plan.parse(input);
    this.activePlan = plan;
    this.total = emptyQuarantineStats();
    this.perSlot = Object.fromEntries(plan.slots.map(({ id }) => [id, emptyQuarantineStats()]));
    this.unknownSlotRejected = 0;
    this.planRegisteredAt = new Date().toISOString();
    return plan;
  }

  clearPlan(): void {
    this.activePlan = null;
    this.total = emptyQuarantineStats();
    this.perSlot = {};
    this.unknownSlotRejected = 0;
    this.planRegisteredAt = null;
  }

  private count(slotId: string | null, key: keyof QuarantineStats): void {
    this.total[key] += 1;
    if (slotId && this.perSlot[slotId]) this.perSlot[slotId]![key] += 1;
  }

  private send(res: ServerResponse, status: number, body: unknown, origin?: string): void {
    if (origin) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-allow-credentials", "true");
    }
    res.statusCode = status;
    if (body === null) {
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (origin) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-allow-credentials", "true");
    }
    if (req.method === "OPTIONS") {
      const requested = req.headers["access-control-request-headers"];
      res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader("access-control-allow-headers", requested || CORS_ALLOW_HEADERS.join(", "));
      res.statusCode = 204;
      res.end();
      return;
    }
    if (this.identify(req, url, undefined).error) {
      req.resume();
      return this.rejectUnknown(res, origin);
    }
    if (url.pathname === SHIM_HEALTH_PATH && req.method === "GET") return this.send(res, 200, { ok: true }, origin);
    if (url.pathname === SHIM_STATS_PATH && req.method === "GET") return this.send(res, 200, this.stats(), origin);
    if (url.pathname === SHIM_PLAN_PATH && req.method === "GET") return this.send(res, 200, this.activePlan, origin);
    if (url.pathname === SHIM_PLAN_PATH) {
      if (req.method === "DELETE") {
        this.clearPlan();
        return this.send(res, 200, { ok: true }, origin);
      }
      if (req.method !== "PUT") return this.send(res, 405, { error: "method_not_allowed" }, origin);
      try {
        const plan = this.setPlan(await readJson(req));
        return this.send(res, 200, { ok: true, runId: plan.runId }, origin);
      } catch (error) {
        return this.send(res, 400, { error: "invalid_plan", detail: error instanceof Error ? error.message : String(error) }, origin);
      }
    }

    const pathAndQuery = `${url.pathname}${url.search}`;
    if (isEventRequestPath(pathAndQuery)) {
      let eventIdentity: string | undefined;
      try {
        const eventPayload = parseJson(await readBody(req));
        if (typeof eventPayload?.identifier === "string") eventIdentity = eventPayload.identifier;
        else if (typeof eventPayload?.identity === "string") eventIdentity = eventPayload.identity;
      } catch {
        // Event batches are quarantined even when their payload is malformed.
      }
      const identified = this.identify(req, url, eventIdentity);
      if (identified.error) return this.rejectUnknown(res, origin);
      this.count(identified.slotId, "eventBatchesBlocked");
      return this.send(res, 204, null, origin);
    }

    let body: Buffer;
    try {
      body = await readBody(req);
    } catch (error) {
      return this.send(res, 400, { error: "invalid_request", detail: String(error) }, origin);
    }
    const parsedBody = parseJson(body);
    const identity = typeof parsedBody?.identifier === "string" ? parsedBody.identifier : undefined;
    const identified = this.identify(req, url, identity);
    if (identified.error) return this.rejectUnknown(res, origin);
    const slot = identified.slotId ? this.activePlan?.slots.find((candidate) => candidate.id === identified.slotId) : undefined;
    const apiPath = url.pathname.replace(/^\/api\/v1(?=\/|$)/, "");
    const identityEndpoint = /^\/identities\/?$/.test(apiPath);
    const flagsRequest = req.method === "GET" && /^\/flags\/?$/.test(apiPath);
    const transientEvaluation = slot && (identityEndpoint || flagsRequest);
    const upstreamPath = `${apiPath || "/"}${url.search}`;
    if (slot && !identityEndpoint && req.method && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      return this.send(res, 403, { error: "preview_write_blocked", message: "Writes other than transient identity evaluation are blocked for preview slots." }, origin);
    }

    try {
      let upstreamResponse: Response;
      if (transientEvaluation) {
        const incomingTraits = Array.isArray(parsedBody?.traits)
          ? parsedBody.traits.filter(isTrait).map((trait) => ({ trait_key: trait.trait_key, trait_value: trait.trait_value }))
          : undefined;
        const syntheticId = `fm:${slot.id}:${randomUUID()}`;
        const identityBody = {
          identifier: syntheticId,
          transient: true,
          traits: mergeTraits(incomingTraits, slot.traits as Record<string, TraitValue>),
        };
        this.count(slot.id, "identitiesForcedTransient");
        const identityQuery = new URLSearchParams(url.search);
        identityQuery.delete("identifier");
        identityQuery.delete("transient");
        const remainingQuery = identityQuery.toString();
        const suffix = remainingQuery ? `?${remainingQuery}` : "";
        const headers = upstreamHeaders(req.headers, true);
        headers.set("content-type", "application/json");
        upstreamResponse = await fetch(`${this.upstreamBase}/identities/${suffix}`, {
          method: "POST",
          headers,
          body: JSON.stringify(identityBody),
        });
      } else {
        upstreamResponse = await fetch(`${this.upstreamBase}${upstreamPath}`, {
          method: req.method,
          headers: upstreamHeaders(req.headers, body.length > 0),
          body: body.length > 0 && !["GET", "HEAD"].includes(req.method ?? "") ? new Uint8Array(body) : undefined,
        });
      }
      const responseBuffer = Buffer.from(await upstreamResponse.arrayBuffer());
      const responseHeaders = new Headers(upstreamResponse.headers);
      responseHeaders.delete("content-encoding");
      responseHeaders.delete("content-length");
      for (const [key, value] of responseHeaders) {
        if (!["transfer-encoding", "connection", "keep-alive"].includes(key.toLowerCase())) res.setHeader(key, value);
      }
      if (origin) {
        res.setHeader("access-control-allow-origin", origin);
        res.setHeader("access-control-allow-credentials", "true");
      }
      let output = responseBuffer;
      if (slot && responseBuffer.length > 0 && isJson(responseHeaders.get("content-type"))) {
        try {
          const payload = JSON.parse(responseBuffer.toString("utf8"));
          const overridden = applyOverrides(payload, slot.flagOverrides);
          const responseBody = transientEvaluation && upstreamResponse.ok && Array.isArray(payload?.flags)
            ? flagsRequest ? payload.flags : { flags: payload.flags, traits: payload.traits ?? [] }
            : overridden;
          output = Buffer.from(JSON.stringify(responseBody));
          res.setHeader("content-type", "application/json; charset=utf-8");
        } catch {
          // Non-JSON response bodies remain byte-for-byte unchanged.
        }
      }
      res.statusCode = upstreamResponse.status;
      res.end(output);
    } catch (error) {
      this.send(res, 502, { error: "upstream_unavailable", detail: error instanceof Error ? error.message : String(error) }, origin);
    }
  }

  private identify(req: IncomingMessage, url: URL, bodyIdentifier: string | undefined): { slotId: string | null; error: boolean } {
    const header = req.headers[SLOT_HEADER];
    if (header !== undefined && (typeof header !== "string" || header.length === 0)) return { slotId: null, error: true };
    const headerSlot = typeof header === "string" && header.length ? header : null;
    const identifier = bodyIdentifier ?? url.searchParams.get("identifier") ?? undefined;
    const previewIdentity = identifier ? decodePreviewIdentity(identifier) : null;
    const identitySlot = previewIdentity?.slotId ?? null;
    const slotId = headerSlot ?? identitySlot;
    if (identifier?.startsWith("fm:") && !previewIdentity) return { slotId, error: true };
    if (headerSlot && identitySlot && headerSlot !== identitySlot) return { slotId: headerSlot, error: true };
    if (!slotId) return { slotId: null, error: false };
    if (!this.activePlan?.slots.some((candidate) => candidate.id === slotId)) return { slotId, error: true };
    return { slotId, error: false };
  }

  private rejectUnknown(res: ServerResponse, origin?: string): void {
    this.unknownSlotRejected += 1;
    this.send(res, UNKNOWN_SLOT_STATUS, { error: "unknown_slot", message: "Register a plan containing this slot before making preview requests." }, origin);
  }
}

function isTrait(value: unknown): value is { trait_key: string; trait_value: TraitValue } {
  if (!value || typeof value !== "object") return false;
  const trait = value as Record<string, unknown>;
  return typeof trait.trait_key === "string" &&
    (typeof trait.trait_value === "string" || typeof trait.trait_value === "number" || typeof trait.trait_value === "boolean");
}

function parseJson(body: Buffer): Record<string, unknown> | null {
  if (!body.length) return null;
  try {
    const value: unknown = JSON.parse(body.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req);
  if (!body.length) throw new Error("request body must be JSON");
  return JSON.parse(body.toString("utf8"));
}

function upstreamHeaders(headers: IncomingMessage["headers"], hasBody: boolean): Headers {
  const result = new Headers();
  for (const name of ["content-type", "accept", "x-environment-key", "authorization"]) {
    const value = headers[name];
    if (typeof value === "string") result.set(name, value);
  }
  if (!result.has("content-type") && hasBody) result.set("content-type", "application/json");
  return result;
}

function isJson(contentType: string | null): boolean {
  return !!contentType && (contentType.includes("application/json") || contentType.includes("+json"));
}

function applyOverrides(payload: unknown, overrides: Record<string, { enabled: boolean; value?: string | number | boolean | null }>): unknown {
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    const object = value as Record<string, unknown>;
    const feature = object.feature && typeof object.feature === "object" ? object.feature as Record<string, unknown> : null;
    const featureName = (typeof feature?.name === "string" ? feature.name : undefined) ??
      (typeof object.feature_name === "string" ? object.feature_name : undefined);
    if (featureName && Object.hasOwn(overrides, featureName)) {
      const override = overrides[featureName]!;
      object.enabled = override.enabled;
      if (Object.hasOwn(override, "value")) {
        object.value = override.value;
        object.feature_state_value = override.value;
      }
      if (object.metadata && typeof object.metadata === "object") {
        const metadata = object.metadata as Record<string, unknown>;
        delete metadata.experiment;
      }
    }
    for (const child of Object.values(object)) visit(child);
  };
  visit(payload);
  return payload;
}

export function createShimServer({ upstreamBase = defaultUpstreamBase } = {}) {
  const shim = new SafeShim(upstreamBase.replace(/\/+$/, ""));
  return createServer((req, res) => {
    void shim.handle(req, res).catch((error: unknown) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: "shim_internal_error", detail: String(error) }));
      } else res.destroy(error instanceof Error ? error : undefined);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  createShimServer().listen(port, "0.0.0.0", () => console.log(`FlagMatrix Safe Shim listening on ${port}; upstream ${defaultUpstreamBase}`));
}
