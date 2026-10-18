import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { SESSION_ROUTES } from "../auth/scopes.ts";
import { routeContract, type RouteContract, type RouteError } from "./_fields.ts";

export interface RegisteredRoute {
  method: string;
  path: string;
}

interface ParameterSpec {
  name: string;
  in: "path" | "query" | "header";
  required?: boolean;
  description?: string;
  schema: Record<string, unknown>;
}

interface OperationSpec {
  tags: string[];
  summary: string;
  description?: string;
  deprecated?: boolean;
  operationId: string;
  parameters?: ParameterSpec[];
  requestBody?: Record<string, unknown>;
  responses: Record<string, unknown>;
  security: Array<Record<string, never[]>>;
}

interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description: string };
  servers: Array<{ url: string; description: string }>;
  tags: Array<{ name: string }>;
  paths: Record<string, Partial<Record<"get" | "post" | "put" | "patch" | "delete", OperationSpec>>>;
  components: { securitySchemes: Record<string, unknown>; schemas: Record<string, unknown>; responses: Record<string, unknown> };
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PUBLIC_PATHS = new Set([
  "/api/v1/health",
  "/api/v1/auth/status",
  "/api/v1/auth/login",
  "/api/v1/auth/logout",
  "/api/v1/auth/setup",
]);
const SESSION_PATHS = new Set([...SESSION_ROUTES].map((route) => normalisePath(route.slice(route.indexOf(" ") + 1))));
// The paths that call the paid model: rate limited, and the provider can fail.
const MODEL_PATH = /^\/api\/v1\/(ai|sms)\/|^\/api\/v1\/captures\/\{id\}\/reparse$|^\/api\/v1\/import\/statements$/;

const JSON_MEDIA = "application/json";
const SCHEMAS = "#/components/schemas/";
const REQUEST_ID_HEADER = { description: "The id this request was logged under; quote it when reporting a failure.", schema: { type: "string" } };

const SHARED_ERRORS: Record<number, { name: string; description: string; codes: string[]; headers?: Record<string, unknown> }> = {
  400: { name: "BadRequest", codes: ["validation_failed", "invalid_json", "invalid_search", "bad_request"],
    description: "The request is malformed. validation_failed names each offending field in issues, an unknown body or query key included; invalid_json means the body did not parse; invalid_search names the search filter at fault." },
  401: { name: "Unauthorized", codes: ["unauthorized"], description: "No valid API key or session." },
  403: { name: "Forbidden", codes: ["insufficient_scope", "user_required", "cross_site_request"],
    description: "The credential may not do this: a read key on a write, a keyless request to an open server where a user is required, or a cross-site browser request." },
  404: { name: "NotFound", codes: ["not_found"], description: "No such route or no row with this id." },
  409: { name: "Conflict", codes: ["conflict"], description: "The write conflicts with stored state; the message says what to read before retrying." },
  413: { name: "PayloadTooLarge", codes: ["payload_too_large"], description: "The body exceeds 15 MB." },
  422: { name: "Unprocessable", codes: ["projection_invalid"],
    description: "The write would leave the ledger in a shape it does not allow: a dangling reference, half a transfer pair, a reconciled row that is not cleared. Nothing was written; the message names the rule." },
  429: { name: "RateLimited", codes: ["rate_limited"], description: "Too many model calls from this address. Wait Retry-After seconds.",
    headers: { "Retry-After": { description: "Seconds to wait before retrying.", schema: { type: "integer", minimum: 1 } } } },
  500: { name: "InternalError", codes: ["internal_error"],
    description: "A server bug. The response carries no detail; a write may or may not have committed, so read the row before retrying.",
    headers: { "X-Request-Id": REQUEST_ID_HEADER } },
  502: { name: "BadGateway", codes: ["model_provider_error"], description: "The AI model provider refused the call; providerStatus carries its status." },
  503: { name: "Unavailable", codes: ["unavailable"], description: "This feature is not configured on the server, such as AI without a model key or login without web sessions." },
};

function schemaFor(schema: z.ZodType, io: "input" | "output" = "output"): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: "draft-2020-12", unrepresentable: "any", io }) as Record<string, unknown>;
}

/** zod writes id-registered schemas under `$defs` with local `$ref`s; OpenAPI wants them under components, so move them there once and repoint every reference. */
function hoistDefinitions(value: unknown, components: Record<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map((item) => hoistDefinitions(item, components));
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "$schema") continue;
    if (key === "$defs" && item && typeof item === "object") {
      for (const [name, definition] of Object.entries(item)) components[name] ??= hoistDefinitions(definition, components);
      continue;
    }
    result[key] = key === "$ref" && typeof item === "string" ? item.replace(/^#\/\$defs\//, SCHEMAS) : hoistDefinitions(item, components);
  }
  return result;
}

function normalisePath(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/\/$/, "") : path;
  return trimmed.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function tagFor(path: string): string {
  const segment = path.split("/").filter(Boolean)[2] ?? "system";
  const names: Record<string, string> = {
    ai: "AI drafts",
    budget: "Budget plan",
    budgets: "Budgets",
    "category-groups": "Categories",
    categories: "Categories",
  };
  return names[segment] ?? humanise(segment);
}

function humanise(value: string): string {
  return value
    .replace(/[{}]/g, "")
    .replaceAll("-", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function resourceName(path: string): string {
  const segments = path.split("/").filter(Boolean).slice(2);
  const meaningful = segments.filter((segment) => !segment.startsWith("{"));
  return humanise(meaningful.at(-1) ?? "resource").toLowerCase();
}

function summaryFor(method: string, path: string): string {
  const name = resourceName(path);
  const isItem = /\{[^}]+\}$/.test(path);
  if (method === "GET") return isItem ? `Get ${name}` : `List ${name}`;
  if (method === "POST") return `Create or run ${name}`;
  if (method === "PUT") return `Replace ${name}`;
  if (method === "PATCH") return `Update ${name}`;
  return `Delete ${name}`;
}

function operationId(method: string, path: string): string {
  const suffix = path
    .replace(/^\/api\/v1\/?/, "")
    .replace(/[{}]/g, "")
    .split(/[\/-]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return method.toLowerCase() + suffix;
}

function pathParameters(path: string): ParameterSpec[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => {
    const name = match[1] ?? "id";
    return {
      name,
      in: "path",
      required: true,
      description: `The ${humanise(name).toLowerCase()}.`,
      schema: { type: "string" },
    };
  });
}

function queryParameters(query: z.ZodObject<z.ZodRawShape> | undefined, components: Record<string, unknown>): ParameterSpec[] {
  if (!query) return [];
  const schema = hoistDefinitions(schemaFor(query, "input"), components) as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {}).map(([name, { description, ...wire }]) => ({
    name, in: "query" as const, required: required.has(name),
    ...(typeof description === "string" ? { description } : {}),
    schema: wire,
  }));
}

function requestHeaderParameters(headers: RouteContract["requestHeaders"]): ParameterSpec[] {
  if (!headers) return [];
  return Object.entries(headers).map(([name, header]) => ({
    name,
    in: "header",
    required: header.required ?? false,
    description: header.description,
    schema: schemaFor(header.schema, "input"),
  }));
}

// createdJson sends it on every 201, so every 201 documents it.
const LOCATION_HEADER = { Location: { description: "The path of the created resource.", schema: { type: "string" } } };

function responseHeaders(status: number, contract: ReturnType<typeof routeContract>, components: Record<string, unknown>): Record<string, unknown> | undefined {
  const headers = contract?.responseHeaders?.[status];
  const declared = headers ? Object.fromEntries(Object.entries(headers).map(([name, header]) => [name, {
    description: header.description,
    schema: hoistDefinitions(schemaFor(header.schema), components),
  }])) : undefined;
  if (status === 201) return { ...LOCATION_HEADER, ...declared };
  return declared;
}

function requestBody(schema: z.ZodType | undefined, optional: boolean, mediaType: string, components: Record<string, unknown>) {
  return schema ? {
    required: !optional,
    content: { [mediaType]: { schema: hoistDefinitions(schemaFor(schema, "input"), components) } },
  } : undefined;
}

function routeErrorResponse(status: number, error: RouteError, components: Record<string, unknown>) {
  const detail = z.object({
    error: z.string().describe("A sentence to show the person."),
    code: z.enum([...error.codes]),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    ...error.fields,
  });
  return {
    description: error.description,
    ...(SHARED_ERRORS[status]?.headers ? { headers: SHARED_ERRORS[status].headers } : {}),
    content: { [JSON_MEDIA]: { schema: hoistDefinitions(schemaFor(detail), components) } },
  };
}

function responsesFor(method: string, path: string, hasBody: boolean, contract: ReturnType<typeof routeContract>, components: Record<string, unknown>) {
  const responses: Record<string, unknown> = {};
  for (const [status, schema] of Object.entries(contract?.responses ?? {})) {
    responses[status] = status === "204"
      ? { description: "Deleted" }
      : {
        description: status === "201" ? "Created" : status === "202" ? "Accepted" : "Success",
        ...(responseHeaders(Number(status), contract, components) ? { headers: responseHeaders(Number(status), contract, components) } : {}),
        content: { [contract?.responseMediaType ?? JSON_MEDIA]: { schema: hoistDefinitions(schemaFor(schema), components) } },
      };
  }
  for (const [status, error] of Object.entries(contract?.errors ?? {})) responses[status] = routeErrorResponse(Number(status), error, components);
  const shared = [400, 401, 403, 404, 500];
  if (hasBody) shared.push(413);
  if (WRITE_METHODS.has(method)) shared.push(409, 422);
  if (MODEL_PATH.test(path)) shared.push(429, 502, 503);
  if (path.startsWith("/api/v1/auth/")) shared.push(503);
  for (const status of shared.sort()) responses[status] ??= { $ref: `#/components/responses/${SHARED_ERRORS[status]?.name}` };
  return responses;
}

const INFO_DESCRIPTION = `The self-hosted API used by Worthnook's phone, web application, CLI, MCP adapter and optional AI features.

Conventions:
- Money is signed integer minor units in every \`*Cents\` field. A transaction's \`amountCents\` and an account's \`balanceCents\` are in the account's currency; \`planAmountCents\`, \`balancePlanCents\` and every budget, total and report figure are in the plan currency. Each currency's scale is published as \`minorDigits\` by \`GET /api/v1/users\` (\`currencies\` lists every one the ledger holds); it is not always two digits. A negative amount leaves the account.
- Dates are \`YYYY-MM-DD\` household calendar dates; timestamps are epoch milliseconds. \`GET /api/v1/users\` publishes the household timezone.
- Every request body and every query is parsed strictly: an unknown key is a 400 \`validation_failed\` naming it, so a dropped field fails loudly instead of looking saved.
- Every non-2xx body is \`{ error, code, ...details }\`: \`error\` is a sentence to show, \`code\` a stable token to switch on. Routes document the codes they add; the shared ones are listed under each status.
- Spending and income come from \`/api/v1/overview\` and \`/api/v1/reports/*\`, which share one definition: spending is gross minus refunds and a refund is never income.
- A client adds up only a complete set of server figures and never classifies rows itself.`;

export function buildOpenApiDocument(routes: RegisteredRoute[], version: string): OpenApiDocument {
  const paths: OpenApiDocument["paths"] = {};
  const seen = new Set<string>();
  const schemas: Record<string, unknown> = {};

  for (const route of routes) {
    const method = route.method.toUpperCase();
    if (!METHODS.has(method) || !route.path.startsWith("/api/v1/")) continue;
    const path = normalisePath(route.path);
    if (path === "/api/v1/openapi.json" || path === "/api/v1/docs" || path.includes("*")) continue;
    const key = `${method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const contract = routeContract(method, path);
    const parameters = [...pathParameters(path), ...queryParameters(contract?.query, schemas), ...requestHeaderParameters(contract?.requestHeaders)];
    const body = requestBody(contract?.body, contract?.optionalBody ?? false, contract?.bodyMediaType ?? JSON_MEDIA, schemas);
    paths[path] ??= {};
    const operationMethod = method.toLowerCase() as "get" | "post" | "put" | "patch" | "delete";
    paths[path][operationMethod] = {
      tags: [tagFor(path)],
      summary: contract?.summary ?? summaryFor(method, path),
      ...(contract?.description ? { description: contract.description } : {}),
      ...(contract?.deprecated ? { deprecated: true } : {}),
      operationId: operationId(method, path),
      ...(parameters.length ? { parameters } : {}),
      ...(body ? { requestBody: body } : {}),
      responses: responsesFor(method, path, body !== undefined, contract, schemas),
      security: PUBLIC_PATHS.has(path) ? []
        : SESSION_PATHS.has(path) ? [{ SessionCookie: [] }]
          : [{ ApiKeyAuth: [] }, { SessionCookie: [] }],
    };
  }

  schemas.Error = hoistDefinitions(schemaFor(z.object({
    error: z.string().describe("A sentence to show the person."),
    code: z.string().describe("A stable snake_case token to switch on. Each response documents the codes it uses."),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional().describe("With validation_failed: one entry per offending field; an empty path means the body itself."),
  }).loose()), schemas);

  return {
    openapi: "3.1.0",
    info: { title: "Worthnook API", version, description: INFO_DESCRIPTION },
    servers: [{ url: "/", description: "This Worthnook server" }],
    tags: [...new Set(Object.values(paths).flatMap((path) => Object.values(path).flatMap((operation) => operation?.tags ?? [])))]
      .sort()
      .map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: "apiKey", in: "header", name: "x-api-key", description: "A user's API key with scope read or read,write. The server acts as that user." },
        SessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "__Secure-worthnook.session_token",
          description: "The web app's login session. A plain-http loopback dev server names it worthnook.session_token.",
        },
      },
      schemas,
      responses: Object.fromEntries(Object.values(SHARED_ERRORS).map(({ name, description, codes, headers }) => [name, {
        description: `${description} Codes: ${codes.join(", ")}.`,
        ...(headers ? { headers } : {}),
        content: { [JSON_MEDIA]: { schema: { $ref: `${SCHEMAS}Error` } } },
      }])),
    },
  };
}

export function createOpenApiRouter(getRoutes: () => RegisteredRoute[], version: string) {
  const router = new Hono<AppEnv>();
  router.get("/openapi.json", (c) => c.json(buildOpenApiDocument(getRoutes(), version)));
  router.get("/docs", (c) => c.html(apiReferenceHtml()));
  return router;
}

function apiReferenceHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="description" content="Browsable reference for the Worthnook self-hosted API." />
    <title>Worthnook API reference</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.63.0/dist/style.css" />
  </head>
  <body>
    <script id="api-reference" data-url="/api/v1/openapi.json"></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.63.0/dist/browser/standalone.js"></script>
  </body>
</html>`;
}
