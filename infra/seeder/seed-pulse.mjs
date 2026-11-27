#!/usr/bin/env node
// FlagMatrix auto-seeder: makes a self-hosted Flagsmith ready for the Pulse example app
// with zero manual key copying. Idempotent: safe to run on every `docker compose up`.
//
// Uses its own organisation: a free-plan Flagsmith org allows only one project.
//
// Needs an admin API token (FLAGMATRIX_ADMIN_TOKEN, or a file at
// FLAGMATRIX_ADMIN_TOKEN_FILE written by admin_token.py). Writes the resulting
// keys to FLAGMATRIX_SEED_OUTPUT (default ./flagmatrix-pulse-seed.json).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const API = (process.env.FLAGSMITH_ADMIN_API_URL ?? "http://localhost:8000/api/v1").replace(/\/+$/, "");
const ORG = process.env.FLAGMATRIX_ORG ?? "FlagMatrix Pulse Demo";
const PROJECT = process.env.FLAGMATRIX_PROJECT ?? "Pulse";
const ENVIRONMENT = process.env.FLAGMATRIX_ENVIRONMENT ?? "Development";
const OUTPUT = path.resolve(process.env.FLAGMATRIX_SEED_OUTPUT ?? "flagmatrix-pulse-seed.json");

const token = await resolveToken();
const log = (...args) => console.log("[seeder]", ...args);

async function resolveToken() {
  if (process.env.FLAGMATRIX_ADMIN_TOKEN) return process.env.FLAGMATRIX_ADMIN_TOKEN.trim();
  const file = process.env.FLAGMATRIX_ADMIN_TOKEN_FILE;
  if (!file) throw new Error("Set FLAGMATRIX_ADMIN_TOKEN or FLAGMATRIX_ADMIN_TOKEN_FILE");
  const text = await readFile(file, "utf8");
  const match = text.match(/FLAGMATRIX_ADMIN_TOKEN=(\w+)/);
  if (!match) throw new Error(`No FLAGMATRIX_ADMIN_TOKEN=<token> line in ${file}`);
  return match[1];
}

async function api(method, route, body) {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: { authorization: `Token ${token}`, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? safeJson(text) : null;
  if (!response.ok) throw new Error(`${method} ${route} → HTTP ${response.status}: ${text.slice(0, 600)}`);
  return data;
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return text; }
}

const list = (data) => (Array.isArray(data) ? data : data?.results ?? []);

async function waitForFlagsmith() {
  const root = API.replace(/\/api\/v1$/, "");
  for (let attempt = 1; attempt <= 90; attempt++) {
    try {
      const response = await fetch(`${root}/health/liveness/`);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error("Flagsmith did not become healthy in time");
}

async function ensure(listRoute, match, createRoute, body) {
  const existing = list(await api("GET", listRoute)).find(match);
  if (existing) return existing;
  return api("POST", createRoute, body);
}

// ---- Pulse definition -------------------------------------------------------
// Pulse is a browser-only billing page. Its checkout bug lives in the
// intersection of the compact pricing layout and the enterprise_trial segment.

const SEGMENTS = [
  { name: "enterprise_trial", description: "Trial workspaces with 50 or more seats", conditions: [["plan", "EQUAL", "trial"], ["seats", "GREATER_THAN_INCLUSIVE", "50"]] },
  { name: "pro_workspaces", description: "Workspaces on the Pro plan", conditions: [["plan", "EQUAL", "pro"]] },
];

const FEATURES = [
  {
    name: "pricing_layout",
    description: "Pricing layout experiment: cards vs comparison table vs compact list",
    type: "MULTIVARIATE",
    enabled: true,
    value: "cards",
    variants: [{ value: "table", weight: 30 }, { value: "compact", weight: 30 }],
  },
  {
    name: "sales_contact_gate",
    description: "Routes large trial workspaces to the sales team",
    type: "STANDARD",
    enabled: false,
    overrides: [{ segment: "enterprise_trial", enabled: true }],
  },
  {
    name: "annual_discount_banner",
    description: "Annual billing discount banner for Pro workspaces",
    type: "STANDARD",
    enabled: false,
    overrides: [{ segment: "pro_workspaces", enabled: true }],
  },
];

// ---- seeding ----------------------------------------------------------------

function featureValue(value) {
  if (value === undefined || value === null) return { type: "unicode", string_value: null };
  if (typeof value === "boolean") return { type: "bool", boolean_value: value };
  if (typeof value === "number") return { type: "int", integer_value: value };
  return { type: "unicode", string_value: String(value) };
}

async function seedSegments(projectId) {
  const ids = {};
  const existing = list(await api("GET", `/projects/${projectId}/segments/?page_size=100`));
  for (const segment of SEGMENTS) {
    const found = existing.find((candidate) => candidate.name === segment.name);
    if (found) { ids[segment.name] = found.id; continue; }
    const created = await api("POST", `/projects/${projectId}/segments/`, {
      name: segment.name,
      description: segment.description,
      project: projectId,
      rules: [{
        type: "ALL",
        rules: [{
          type: "ALL",
          rules: [],
          conditions: segment.conditions.map(([property, operator, value]) => ({ property, operator, value })),
        }],
        conditions: [],
      }],
    });
    ids[segment.name] = created.id;
    log(`segment ${segment.name} created`);
  }
  return ids;
}

async function seedFeatures(projectId, environment, segmentIds) {
  const existing = list(await api("GET", `/projects/${projectId}/features/?page_size=100`));
  const features = {};
  for (const spec of FEATURES) {
    let feature = existing.find((candidate) => candidate.name === spec.name);
    if (!feature) {
      feature = await api("POST", `/projects/${projectId}/features/`, {
        name: spec.name,
        description: spec.description,
        type: spec.type,
        default_enabled: spec.enabled,
        initial_value: spec.value ?? null,
        project: projectId,
        multivariate_options: (spec.variants ?? []).map((variant) => ({
          type: "unicode",
          string_value: variant.value,
          default_percentage_allocation: variant.weight,
        })),
      });
      log(`feature ${spec.name} created`);
    }
    features[spec.name] = feature;
    await seedOverrides(spec, feature, environment, segmentIds);
  }
  return features;
}

async function seedOverrides(spec, feature, environment, segmentIds) {
  if (!spec.overrides?.length) return;
  const featureSegments = list(await api("GET", `/features/feature-segments/?environment=${environment.id}&feature=${feature.id}&page_size=100`));
  const ordered = [];
  for (const override of spec.overrides) {
    const segmentId = segmentIds[override.segment];
    let featureSegment = featureSegments.find((candidate) => candidate.segment === segmentId);
    if (!featureSegment) {
      featureSegment = await api("POST", "/features/feature-segments/", { feature: feature.id, segment: segmentId, environment: environment.id });
      await api("POST", "/features/featurestates/", {
        enabled: override.enabled,
        feature_state_value: featureValue(override.value),
        feature: feature.id,
        environment: environment.id,
        feature_segment: featureSegment.id,
      });
      log(`override ${spec.name} ← ${override.segment} (${override.enabled ? "on" : "off"})`);
    }
    ordered.push(featureSegment.id);
  }
  await api("POST", "/features/feature-segments/update-priorities/", ordered.map((id, priority) => ({ id, priority })));
}

async function main() {
  await waitForFlagsmith();
  const organisation = await ensure("/organisations/", (o) => o.name === ORG, "/organisations/", { name: ORG });
  const project = await ensure(`/projects/?organisation=${organisation.id}`, (p) => p.name === PROJECT, "/projects/", { name: PROJECT, organisation: organisation.id });
  const environment = await ensure(`/environments/?project=${project.id}`, (e) => e.name === ENVIRONMENT, "/environments/", { name: ENVIRONMENT, project: project.id });
  log(`environment ${environment.name} (${environment.api_key})`);
  const segmentIds = await seedSegments(project.id);
  await seedFeatures(project.id, environment, segmentIds);
  const output = {
    organisationId: organisation.id,
    projectId: project.id,
    environmentId: environment.id,
    environmentKey: environment.api_key,
    seededAt: new Date().toISOString(),
  };
  await mkdir(path.dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, `${JSON.stringify(output, null, 2)}\n`);
  log(`done → ${OUTPUT}`);
}

main().catch((error) => {
  console.error("[seeder] failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
