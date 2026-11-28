/** A fake Flagsmith admin API (node:http) with realistic payloads, for tests. */
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";

export interface FakeAdmin {
  url: string;
  server: Server;
  requests: Array<{ url: string; authorization?: string }>;
  close(): Promise<void>;
}

export const ENV_KEY = "ENVKEY123";

const seg = (property: string, value: string) => ({ type: "ALL", rules: [], conditions: [{ operator: "EQUAL", property, value }] });
const segments = [
  { id: 10, name: "free_metro_users", description: "", feature: null,
    rules: [{ type: "ALL", conditions: [], rules: [{ type: "ALL", rules: [], conditions: [
      { operator: "EQUAL", property: "plan", value: "free" }, { operator: "EQUAL", property: "city_tier", value: "metro" }] }] }] },
  { id: 11, name: "vip_beta", description: "Opted-in beta testers", feature: null, rules: [{ type: "ALL", conditions: [], rules: [seg("beta_opt_in", "true")] }] },
];

export interface FakeOptions {
  /** Accept only this Authorization header value. */
  authorization?: string;
  experiments?: "ok" | "forbidden";
  /** Serve list endpoints in two pages. */
  paginate?: boolean;
}

export async function startFakeAdmin(options: FakeOptions = {}): Promise<FakeAdmin> {
  const requests: FakeAdmin["requests"] = [];
  const page = (req: IncomingMessage, rows: unknown[], origin: string): unknown => {
    if (!options.paginate || rows.length < 2) return { count: rows.length, next: null, results: rows };
    const url = new URL(req.url!, origin);
    if (url.searchParams.get("page") === "2") return { count: rows.length, next: null, results: rows.slice(1) };
    url.searchParams.set("page", "2");
    // A different host in `next` must not leak the token: the client re-anchors it.
    return { count: rows.length, next: `http://flagsmith.internal:9${url.pathname}${url.search}`, results: rows.slice(0, 1) };
  };
  const server = createServer((req, res) => {
    requests.push({ url: req.url ?? "", authorization: req.headers.authorization });
    const origin = `http://${req.headers.host}`;
    const url = new URL(req.url!, origin);
    const send = (status: number, body: unknown) => { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); };
    if (options.authorization && req.headers.authorization !== options.authorization) return send(401, { detail: "Invalid token." });
    const p = url.pathname.replace(/^\/api\/v1/, "");
    const env = { id: 5, name: "Development", api_key: ENV_KEY, project: 1 };
    if (p === "/organisations/") return send(200, { count: 1, next: null, results: [{ id: 1, name: "Acme" }] });
    if (p === "/projects/") return send(200, [{ id: 1, name: "Acme Shop", organisation: 1 }]);
    if (p === "/projects/1/") return send(200, { id: 1, name: "Acme Shop", organisation: 1 });
    if (p === "/environments/" && url.searchParams.get("project") === "1") {
      return send(200, page(req, [env, { id: 6, name: "Production", api_key: "PRODKEY", project: 1 }], origin));
    }
    if (p === `/environments/${ENV_KEY}/`) return send(200, env);
    if (p === "/projects/1/features/") {
      return send(200, page(req, [
        { id: 100, name: "checkout_flow", type: "MULTIVARIATE", description: "Which checkout the shopper sees", initial_value: "classic", default_enabled: true,
          multivariate_options: [
            { id: 1, type: "unicode", string_value: "express_sheet", default_percentage_allocation: 0 },
            { id: 2, type: "unicode", string_value: "split_pay", default_percentage_allocation: 0 }] },
        { id: 101, name: "loyalty_upsell_bar", type: "STANDARD", description: "", initial_value: null, default_enabled: false, multivariate_options: [] },
        { id: 102, name: "dark_mode", type: "STANDARD", description: "Dark theme", initial_value: null, default_enabled: false, multivariate_options: [] },
      ], origin));
    }
    if (p === "/features/featurestates/") {
      return send(200, { count: 5, next: null, results: [
        { id: 1, feature: 100, enabled: true, feature_state_value: { type: "unicode", string_value: "classic" }, feature_segment: null, identity: null, version: 1 },
        { id: 2, feature: 101, enabled: false, feature_state_value: null, feature_segment: null, identity: null, version: 1 },
        { id: 3, feature: 101, enabled: true, feature_state_value: null, feature_segment: 900, identity: null, version: 1 },
        { id: 4, feature: 102, enabled: false, feature_state_value: null, feature_segment: null, identity: null, version: 1 },
        { id: 5, feature: 102, enabled: true, feature_state_value: null, feature_segment: null, identity: "someone", version: 1 },
      ] });
    }
    if (p === "/features/feature-segments/" && !url.searchParams.get("feature")) return send(400, { feature: ["This field is required."] });
    if (p === "/features/feature-segments/" && url.searchParams.get("feature") !== "101") return send(200, { count: 0, next: null, results: [] });
    if (p === "/features/feature-segments/") return send(200, { count: 1, next: null, results: [{ id: 900, feature: 101, segment: 10, segment_name: "free_metro_users", priority: 0 }] });
    if (p === "/projects/1/segments/") return send(200, { count: 2, next: null, results: segments });
    if (p === `/environments/${ENV_KEY}/experiments/`) {
      if (options.experiments === "forbidden") return send(403, { detail: "not allowed" });
      return send(200, { count: 1, next: null, results: [{ id: 7, name: "Checkout A/B/C", status: "running", feature: { name: "checkout_flow" }, metrics: [{ metric_name: "order_placed" }] }] });
    }
    if (p === `/environments/${ENV_KEY}/experiments/7/`) {
      return send(200, { id: 7, name: "Checkout A/B/C", status: "running",
        feature: { name: "checkout_flow", initial_value: "classic", multivariate_options: [
          { id: 1, string_value: "express_sheet", default_percentage_allocation: 0 }, { id: 2, string_value: "split_pay", default_percentage_allocation: 0 }] },
        metrics: [{ metric_name: "order_placed" }],
        experiment_rollout: { feature_state_value: { type: "string", string_value: "classic" }, multivariate_feature_state_values: [
          { multivariate_feature_option: 1, percentage_allocation: 40 }, { multivariate_feature_option: 2, percentage_allocation: 20 }] } });
    }
    return send(404, { detail: "Not found." });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return {
    url: `http://127.0.0.1:${address.port}/api/v1`, server, requests,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
