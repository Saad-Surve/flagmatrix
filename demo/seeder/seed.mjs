#!/usr/bin/env node
// Crave demo seeder: makes a self-hosted Flagsmith ready for the Crave demo with zero manual
// key copying. Idempotent: safe to run on every `docker compose up`.
//
// Needs an admin API token (FLAGMATRIX_ADMIN_TOKEN, or a file at FLAGMATRIX_ADMIN_TOKEN_FILE:
// the token alone, or a FLAGMATRIX_ADMIN_TOKEN=<token> line). Writes the environment key
// to FLAGMATRIX_SEED_OUTPUT (default ./flagmatrix-seed.json) for crave-web and crave-pricing.
// This script knows nothing about FlagMatrix: it only prepares Flagsmith like a founder would.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const API = (process.env.FLAGSMITH_ADMIN_API_URL ?? "http://localhost:8000/api/v1").replace(/\/+$/, "");
const ORG = process.env.FLAGMATRIX_ORG ?? "FlagMatrix Demo";
const PROJECT = process.env.FLAGMATRIX_PROJECT ?? "Crave";
const ENVIRONMENT = process.env.FLAGMATRIX_ENVIRONMENT ?? "Development";
const OUTPUT = path.resolve(process.env.FLAGMATRIX_SEED_OUTPUT ?? "flagmatrix-seed.json");

const token = await resolveToken();
const log = (...args) => console.log("[seeder]", ...args);

async function resolveToken() {
  if (process.env.FLAGMATRIX_ADMIN_TOKEN) return process.env.FLAGMATRIX_ADMIN_TOKEN.trim();
  const file = process.env.FLAGMATRIX_ADMIN_TOKEN_FILE;
  if (!file) throw new Error("Set FLAGMATRIX_ADMIN_TOKEN or FLAGMATRIX_ADMIN_TOKEN_FILE");
  const text = await readFile(file, "utf8");
  const match = text.match(/FLAGMATRIX_ADMIN_TOKEN=(\w+)/);
  const token = (match ? match[1] : text).trim();
  if (!token) throw new Error(`No admin token in ${file}`);
  return token;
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

// ---- demo definition --------------------------------------------------------

const SEGMENTS = [
  {
    name: "free_metro_users",
    description: "Free-plan customers who order from a metro city (plan is free and city tier is metro). The target of the delivery-fee and upsell experiments.",
    conditions: [["plan", "EQUAL", "free"], ["city_tier", "EQUAL", "metro"]],
  },
  {
    name: "vip_beta",
    description: "Customers who opted into the beta programme. Always wins over other segments so beta testers never see upsells or surge pricing.",
    conditions: [["beta_opt_in", "EQUAL", "true"]],
  },
  {
    name: "pro_members",
    description: "Crave Pro subscribers (plan is pro): free delivery, 10% member discount and no upsells.",
    conditions: [["plan", "EQUAL", "pro"]],
  },
];

const STANDARD_ETA = JSON.stringify({ etaMins: 38, fee: 0, label: "Standard" });
const EXPRESS_ETA = JSON.stringify({ etaMins: 18, fee: 29, label: "Express" });
const PRO_ETA = JSON.stringify({ etaMins: 26, fee: 0, label: "Priority" });
const PRO_DISCOUNT = JSON.stringify({ discountPct: 10 });
const BETA_ETA = JSON.stringify({ etaMins: 22, fee: 0, label: "Beta Priority" });
const SURGE = JSON.stringify({ surgeFee: 19 });
const SPLIT_PAY = JSON.stringify({ installments: 3, minOrderValue: 240 });

// Segment overrides are listed highest priority first (Flagsmith priority 0 wins). A VIP beta
// tester on the free plan in a metro city matches free_metro_users too; vip_beta must win.
const FEATURES = [
  {
    name: "checkout_flow",
    description: "A/B/C checkout experiment: classic review screen vs express bottom sheet vs split pay (3 instalments). Exposure is recorded in the browser; metric is order_placed.",
    type: "MULTIVARIATE",
    enabled: true,
    value: "classic",
    variants: [{ value: "express_sheet", weight: 40 }, { value: "split_pay", weight: 20 }],
  },
  {
    name: "delivery_eta_mode",
    description: "Server-side JSON remote config read by the pricing service: delivery time, delivery fee and label per customer segment.",
    type: "STANDARD",
    enabled: true,
    value: STANDARD_ETA,
    overrides: [
      { segment: "vip_beta", enabled: true, value: BETA_ETA },
      { segment: "pro_members", enabled: true, value: PRO_ETA },
      { segment: "free_metro_users", enabled: true, value: EXPRESS_ETA },
    ],
  },
  {
    name: "loyalty_upsell_bar",
    description: "Sticky Crave Pro upsell bar pinned to the bottom of the screen. On for free metro users; off for beta testers and Pro members.",
    type: "STANDARD",
    enabled: false,
    overrides: [
      { segment: "vip_beta", enabled: false },
      { segment: "pro_members", enabled: false },
      { segment: "free_metro_users", enabled: true },
    ],
  },
  {
    name: "surge_fee_banner",
    description: "Surge pricing for busy metro hours: shows the banner in the app and adds the surge fee (value: surgeFee) in the pricing service.",
    type: "STANDARD",
    enabled: false,
    value: SURGE,
    overrides: [
      { segment: "vip_beta", enabled: false },
      { segment: "pro_members", enabled: false },
      { segment: "free_metro_users", enabled: true, value: SURGE },
    ],
  },
  {
    name: "member_discount",
    description: "Server-side JSON remote config: percentage taken off the cart for Crave Pro members (off for everyone else).",
    type: "STANDARD",
    enabled: false,
    value: PRO_DISCOUNT,
    overrides: [{ segment: "pro_members", enabled: true, value: PRO_DISCOUNT }],
  },
  {
    name: "split_pay_config",
    description: "Server-side JSON remote config for Split Pay in the pricing service: number of instalments and the minimum order value that qualifies.",
    type: "STANDARD",
    enabled: true,
    value: SPLIT_PAY,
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
    if (found) {
      ids[segment.name] = found.id;
      if (found.description !== segment.description) {
        await api("PATCH", `/projects/${projectId}/segments/${found.id}/`, { description: segment.description });
        log(`segment ${segment.name} description updated`);
      }
      continue;
    }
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
    } else if (feature.description !== spec.description) {
      feature = await api("PATCH", `/projects/${projectId}/features/${feature.id}/`, { description: spec.description });
      log(`feature ${spec.name} description updated`);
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

async function seedWarehouse(envKey) {
  const connections = list(await api("GET", `/environments/${envKey}/warehouse-connections/`));
  if (connections.length) return connections[0];
  const created = await api("POST", `/environments/${envKey}/warehouse-connections/`, {
    warehouse_type: "postgres",
    config: { source: "flagsmith_database" },
  });
  log("warehouse connection → Flagsmith Postgres");
  return created;
}

async function seedExperiment(envKey, feature) {
  const metrics = list(await api("GET", `/environments/${envKey}/experiment-metrics/`));
  let metric = metrics.find((candidate) => candidate.name === "order_placed");
  if (!metric) {
    metric = await api("POST", `/environments/${envKey}/experiment-metrics/`, {
      name: "order_placed",
      description: "Orders placed after reaching checkout",
      aggregation: "occurrence",
      direction: "up",
      definition: { version: 1, event: "order_placed" },
    });
    log("metric order_placed created");
  }
  const experiments = list(await api("GET", `/environments/${envKey}/experiments/`));
  let experiment = experiments.find((candidate) => candidate.name === "Checkout flow A/B/C" && candidate.status !== "completed");
  if (!experiment) {
    const detail = await api("GET", `/projects/${feature.project}/features/${feature.id}/`);
    const options = detail.multivariate_options ?? [];
    experiment = await api("POST", `/environments/${envKey}/experiments/`, {
      feature: feature.id,
      name: "Checkout flow A/B/C",
      hypothesis: "An express bottom sheet lifts order_placed without hurting split pay.",
      metrics: [{ metric: metric.id, expected_direction: "increase" }],
      experiment_rollout: {
        enabled: true,
        rollout_percentage: 100,
        feature_state_value: { type: "string", value: "classic" },
        multivariate_feature_state_values: options.map((option) => ({
          multivariate_feature_option: option.id,
          percentage_allocation: option.default_percentage_allocation,
        })),
        audience: { match: "any", segment_ids: [] },
      },
    });
    log("experiment Checkout flow A/B/C created");
  }
  if (experiment.status === "created" || experiment.status === "paused") {
    experiment = await api("POST", `/environments/${envKey}/experiments/${experiment.id}/start/`);
    log("experiment started");
  }
  return { metric, experiment };
}

async function readPreviousOutput() {
  try { return JSON.parse(await readFile(OUTPUT, "utf8")); } catch { return {}; }
}

async function main() {
  await waitForFlagsmith();
  const organisation = await ensure("/organisations/", (o) => o.name === ORG, "/organisations/", { name: ORG });
  const project = await ensure(`/projects/?organisation=${organisation.id}`, (p) => p.name === PROJECT, "/projects/", { name: PROJECT, organisation: organisation.id });
  const environment = await ensure(`/environments/?project=${project.id}`, (e) => e.name === ENVIRONMENT, "/environments/", { name: ENVIRONMENT, project: project.id });
  log(`environment ${environment.name} (${environment.api_key})`);
  const segmentIds = await seedSegments(project.id);
  const features = await seedFeatures(project.id, environment, segmentIds);
  const warehouse = await seedWarehouse(environment.api_key);
  const { metric, experiment } = await seedExperiment(environment.api_key, features.checkout_flow);
  const previous = await readPreviousOutput();
  const output = {
    ...previous,
    organisationId: organisation.id,
    projectId: project.id,
    environmentId: environment.id,
    environmentKey: environment.api_key,
    warehouseConnectionId: warehouse.id,
    metricId: metric.id,
    experimentId: experiment.id,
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
