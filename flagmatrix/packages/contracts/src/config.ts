/**
 * flagmatrix.yml — deployment configuration (see docs/design/product-v2.md §3).
 * This is the *file* shape; `loadConfig()` in @flagmatrix/runner merges it with
 * environment variables and resolves paths/secrets into a `ResolvedConfig`.
 */
import { z } from "zod";
import { Flow, Id } from "./matrix.js";

/** http(s) URL with a host ("shop:3000" parses as a URL with scheme "shop", so it is rejected). */
const HttpUrl = z.url({ protocol: /^https?$/, hostname: z.regexes.hostname });

export const AppConfig = z.object({
  /** Lowercase id, used in URLs and file names. */
  id: Id,
  name: z.string().min(1).optional(),
  /** How FlagMatrix's browsers reach the app. */
  url: HttpUrl,
  /** Optional "open app" link for humans. */
  publicUrl: HttpUrl.optional(),
  flagsmith: z.object({
    /** Project name or numeric id. */
    project: z.union([z.string(), z.number()]).optional(),
    /** Environment name, numeric id, or client-side key. */
    environment: z.union([z.string(), z.number()]).optional(),
    environmentKey: z.string().min(1).optional(),
    /** Flagsmith URL as this app's browser code sees it. */
    browserApiUrl: HttpUrl.optional(),
  }).default({}),
  /** matrix.json path, relative to the config file. Absent = generated from Flagsmith. */
  matrix: z.string().min(1).optional(),
  generate: z.object({
    features: z.array(z.string()).default([]),
    mobile: z.boolean().default(false),
  }).default({ features: [], mobile: false }),
  flows: z.array(Flow).default([]),
});

export const Config = z.object({
  version: z.literal(1).default(1),
  flagsmith: z.object({
    apiUrl: HttpUrl.optional(),
    adminToken: z.string().min(1).optional(),
    adminTokenFile: z.string().min(1).optional(),
    /** Authorization scheme for the admin credential; default auto (a key containing "." is an Organisation API key). */
    adminAuthScheme: z.enum(["Token", "Api-Key"]).optional(),
    browserApiUrl: HttpUrl.optional(),
  }).default({}),
  runner: z.object({
    maxWorkers: z.number().int().positive().optional(),
    chromiumPath: z.string().min(1).optional(),
    browserWsEndpoint: z.string().min(1).optional(),
  }).default({}),
  studio: z.object({
    publicUrl: HttpUrl.optional(),
    token: z.string().min(1).optional(),
  }).default({}),
  apps: z.array(AppConfig).default([]).superRefine((apps, ctx) => {
    const seen = new Set<string>();
    apps.forEach((app, i) => {
      if (seen.has(app.id)) ctx.addIssue({ code: "custom", path: [i, "id"], message: `duplicate app id "${app.id}"` });
      seen.add(app.id);
    });
  }),
});

export type AppConfig = z.infer<typeof AppConfig>;
export type Config = z.infer<typeof Config>;
