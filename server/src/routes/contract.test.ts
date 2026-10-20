import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import { insertUsers, testWebAuth } from "../auth/test_users.ts";
import { setUserPassword } from "../auth/users.ts";
import type { AppConfig } from "../config.ts";
import * as tables from "../db/schema.ts";
import { routeContract } from "./_fields.ts";
import { memoryDatabase } from "../db/test_database.ts";

const seedConfig = {
  version: "contract-test", revision: "test", timezone: "UTC",
  defaultCurrency: "INR", currencyMinorDigits: 2,
  ai: { enabled: true }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
} as AppConfig;

function seededApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(tables.accounts).values({ id: "a1", name: "Checking" }).run();
  insertUsers(db);
  db.insert(tables.categoryGroups).values({ id: "g1", name: "Needs" }).run();
  db.insert(tables.categories).values({ id: "c1", groupId: "g1", name: "Food" }).run();
  db.insert(tables.transactions).values({
    id: "t1", accountId: "a1", categoryId: "c1", date: "2026-09-15",
    amountCents: -1200, payeeName: "Market", origin: "manual",
  }).run();
  db.insert(tables.transactions).values({
    id: "statement1", accountId: "a1", date: "2026-09-10",
    amountCents: -100, origin: "statement",
  }).run();
  db.insert(tables.smsCaptures).values([
    { id: "cap1", sender: "HDFCBK", body: "Rs 100 debited", receivedAt: 1,
      sourceRef: "sms:contract1", status: "unreadable" },
    { id: "cap2", sender: "HDFCBK", body: "Rs 200 debited", receivedAt: 2,
      sourceRef: "sms:contract2", status: "unreadable" },
  ]).run();
  return { app: createApp({ db, config: seedConfig }), sqlite };
}

test("every mounted JSON write publishes its colocated request schema", () => {
  const { app, sqlite } = seededApp();
  try {
    const missing = app.routes.filter((route) =>
      ["POST", "PUT", "PATCH"].includes(route.method) && route.path.startsWith("/api/v1/") &&
      !["/api/v1/docs", "/api/v1/openapi.json"].includes(route.path) &&
      !routeContract(route.method, route.path)?.body,
    ).map((route) => `${route.method} ${route.path}`);
    expect(missing).toEqual([]);
    const mobileFamilies = new Set([
      "health", "users", "keys", "accounts", "category-groups", "categories",
      "payees", "tags", "transactions", "overview",
      "reports", "budget", "ai", "sms", "captures", "import",
    ]);
    const undocumented = app.routes.filter((route) => {
      const family = route.path.split("/")[3];
      if (!family || !mobileFamilies.has(family) || !["GET", "POST", "PATCH", "PUT", "DELETE"].includes(route.method)) return false;
      const success = routeContract(route.method, route.path)?.responses;
      return !success || !Object.keys(success).some((status) => Number(status) >= 200 && Number(status) < 300);
    }).map((route) => `${route.method} ${route.path}`);
    expect(undocumented).toEqual([]);
  } finally {
    sqlite.close();
  }
});

test("every create answers 201 with Location naming the new resource, and the document says so", async () => {
  const { app, sqlite } = seededApp();
  try {
    const spec = await (await app.request("/api/v1/openapi.json")).json() as { paths: Record<string, Record<string, { responses: Record<string, { headers?: Record<string, unknown> }> }>> };
    const undocumented = Object.entries(spec.paths).flatMap(([path, operations]) => Object.entries(operations)
      .filter(([, operation]) => operation.responses["201"] && !operation.responses["201"].headers?.Location)
      .map(([method]) => `${method} ${path}`));
    expect(undocumented).toEqual([]);
    for (const [path, body, location] of [
      ["/api/v1/accounts", { id: "a2", name: "Savings" }, "/api/v1/accounts/a2"],
      ["/api/v1/category-groups", { id: "g2", name: "Wants" }, "/api/v1/category-groups/g2"],
      ["/api/v1/categories", { id: "c2", name: "Fun", groupId: "g1" }, "/api/v1/categories/c2"],
      ["/api/v1/tags", { name: "Trip" }, "/api/v1/tags/"],
      ["/api/v1/recurrences", { accountId: "a1", amountCents: -1, cadence: "monthly", nextDate: "2026-10-01" }, "/api/v1/recurrences/"],
      ["/api/v1/rules", { name: "Cafe", triggerPayload: { match: "all", conditions: [{ field: "payee", op: "is", value: "Cafe" }] }, actionPayload: { actions: [{ type: "set_category", value: "c1" }] } }, "/api/v1/rules/"],
      ["/api/v1/transactions", { id: "t9", accountId: "a1", amountCents: -1, date: "2026-09-15" }, "/api/v1/transactions/t9"],
      ["/api/v1/transactions", { id: "t10", accountId: "a1", transferAccountId: "a2", amountCents: -1, date: "2026-09-15" }, "/api/v1/transactions/t10"],
    ] as const) {
      const response = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(response.status, path).toBe(201);
      const header = response.headers.get("location") ?? "";
      expect(header.startsWith(location), `${path}: ${header}`).toBe(true);
      expect(header.length, path).toBeGreaterThan(location.endsWith("/") ? location.length : location.length - 1);
    }
  } finally {
    sqlite.close();
  }
});

// A dropped route answers the generic 404, so a stale client fails loudly instead of reaching a handler with a new meaning.
test.each([
  ["POST", "/api/v1/transactions/pair-existing"],
  ["GET", "/api/v1/transactions"],
  ["POST", "/api/v1/transactions/t1/recategorise"],
  ["GET", "/api/v1/summary"],
  ["GET", "/api/v1/budget/age-of-money"],
  ["GET", "/api/v1/reports/balances"],
  ["GET", "/api/v1/reports/flow"],
  ["GET", "/api/v1/reports/household-split"],
  ["GET", "/api/v1/reports/punchcard"],
  ["GET", "/api/v1/reports/category-history"],
  ["GET", "/api/v1/reviews/monthly"],
  ["POST", "/api/v1/reviews/duplicates/dismiss"],
  ["POST", "/api/v1/reviews/duplicates/undismiss"],
  ["POST", "/api/v1/reviews/card-payments/dismiss"],
  ["POST", "/api/v1/reviews/card-payments/undismiss"],
  ["GET", "/api/v1/reviews/queue"],
  ["GET", "/api/v1/reviews/duplicates"],
  ["GET", "/api/v1/reviews/card-payments"],
  ["POST", "/api/v1/reviews/duplicates/confirm"],
  ["POST", "/api/v1/reviews/duplicates/clear"],
  ["POST", "/api/v1/reviews/card-payments/convert"],
  ["POST", "/api/v1/transactions/t1/review"],
  ["POST", "/api/v1/keys/k1/revoke"],
  ["POST", "/api/v1/oauth/connections/disconnect"],
  ["POST", "/api/v1/auth/change-password"],
  ["GET", "/api/v1/auth/session"],
] as const)("removed route %s %s answers 404", async (method: string, path: string) => {
  const { app, sqlite } = seededApp();
  try {
    const response = await app.request(path, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "not_found" });
    expect(app.routes.some((route) => route.method === method && route.path === path)).toBe(false);
  } finally {
    sqlite.close();
  }
});

test("card conversion emits candidate IDs only for real ambiguity", async () => {
  const { app, sqlite } = seededApp();
  try {
    sqlite.run("INSERT INTO accounts (id, name, kind) VALUES ('card', 'Card', 'checking')");
    sqlite.run("UPDATE transactions SET cleared = 1, reconciled = 1 WHERE id = 't1'");
    const convert = () => app.request("/api/v1/transactions/t1/convert-to-transfer", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ counterpartAccountId: "card" }),
    });
    const locked = await convert();
    expect(locked.status).toBe(409);
    expect(await locked.json()).toEqual({ code: "conflict", error: "Reconciled rows keep their account and category; unreconcile first" });
    sqlite.run("UPDATE transactions SET reconciled = 0 WHERE id = 't1'");
    sqlite.run("INSERT INTO transactions (id, account_id, date, amount_cents) VALUES ('candidate1', 'card', '2026-09-15', 1200), ('candidate2', 'card', '2026-09-15', 1200)");
    const ambiguous = await convert();
    expect(ambiguous.status).toBe(409);
    expect(await ambiguous.json()).toEqual({ code: "conflict", error: "Several rows could be the other leg; choose one", candidates: ["candidate1", "candidate2"] });
  } finally {
    sqlite.close();
  }
});

test.each([
  ["accounts", "/api/v1/accounts", { name: "Checking", staleAccount: 1 }],
  ["category groups", "/api/v1/category-groups", { name: "Extra", staleGroup: 1 }],
  ["categories", "/api/v1/categories", { name: "Extra", groupId: "g1", staleCategory: 1 }],
  ["tags", "/api/v1/tags", { name: "Extra", staleTag: 1 }],
  ["recurrences", "/api/v1/recurrences", { accountId: "a1", amountCents: -1, cadence: "monthly", nextDate: "2026-10-01", staleRecurrence: 1 }],
  ["budget", "/api/v1/budget/assign", { categoryId: "c1", month: "2026-09", assignedCents: 1, staleBudget: 1 }],
  ["transactions", "/api/v1/transactions", { accountId: "a1", amountCents: -1, date: "2026-09-15", staleTransaction: 1 }],
  ["convert to transfer", "/api/v1/transactions/t1/convert-to-transfer", { counterpartAccountId: "a1", staleConvert: 1 }],
  ["rules", "/api/v1/rules/import", { version: 1, rules: [], staleRule: 1 }],
  ["sms", "/api/v1/sms/ingest", { sender: "HDFCBK", body: "Rs 100 debited", staleSms: 1 }],
  ["captures confirm", "/api/v1/captures/cap1/confirm", { accountId: "a1", amountCents: -100, date: "2026-09-15", staleCapture: 1 }],
  ["captures dismiss", "/api/v1/captures/cap2/dismiss", { staleCapture: 1 }],
  ["captures reparse", "/api/v1/captures/cap2/reparse", { parseHint: "test", staleCapture: 1 }],
  ["ai", "/api/v1/ai/quick-entry/parse", { text: "tea 100", today: "2026-09-15", minorDigits: 2, staleAi: 1 }],
  ["reconcile", "/api/v1/import/reconcile", { accountId: "a1", lines: [], staleReconcile: 1 }],
  ["confirm", "/api/v1/import/confirm", { accountId: "a1", lines: [], selectedMissingLineIds: [], staleConfirm: 1 }],
  ["insights", "/api/v1/import/insights", { accountId: "a1", lines: [], acknowledgedLedgerOnlyIds: [], statementTotalCents: null, paymentDueDate: null, asOf: "2026-09-15", staleInsights: 1 }],
] as const)("%s rejects a stale body field by name", async (_family, path, body) => {
  const { app, sqlite } = seededApp();
  try {
    const response = await app.request(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const field = Object.keys(body).find((key) => key.startsWith("stale"))!;
    expect(response.status, path).toBe(400);
    const error = await response.json() as { error: string; code: string; issues: Array<{ message: string }> };
    expect(error.code).toBe("validation_failed");
    expect(error.error).toContain(field);
    expect(error.issues.some((issue) => issue.message.includes(field))).toBe(true);
  } finally {
    sqlite.close();
  }
});

test("nested statement lines cannot hide unknown fields", async () => {
  const { app, sqlite } = seededApp();
  try {
    const response = await app.request("/api/v1/import/reconcile", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "a1", lines: [{ lineId: "l1", importedId: "ref1", date: "2026-09-15", amountCents: -100, payee: null, notes: null, silentlyLost: 1 }] }),
    });
    expect(response.status).toBe(400);
    expect((await response.json() as { error: string }).error).toContain("silentlyLost");
  } finally {
    sqlite.close();
  }
});
test("statement category hints accept only bounded strings and remain optional", async () => {
  const { app, sqlite } = seededApp();
  try {
    const baseLine = {
      lineId: "hint", importedId: "statement:hint", date: "2026-09-16",
      amountCents: -1300, payee: "Another shop", notes: null,
    };
    for (const hint of [5, "x".repeat(81)]) {
      const response = await app.request("/api/v1/import/reconcile", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: "a1", lines: [{ ...baseLine, categoryHint: hint }] }),
      });
      expect(response.status).toBe(400);
    }
    const response = await app.request("/api/v1/import/confirm", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "a1", lines: [{ ...baseLine, categoryHint: "Food" }], selectedMissingLineIds: ["hint"] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      createdRows: [{ lineId: "hint", categoryId: "c1", categorySource: "hint" }],
    });
  } finally {
    sqlite.close();
  }
});

interface JsonSchema {
  $ref?: string;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  const?: unknown;
  enum?: unknown[];
  type?: string | string[];
  items?: JsonSchema;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: JsonSchema | boolean;
}
interface PublishedDocument {
  paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema: JsonSchema }> }> }>>;
  components: { schemas: Record<string, JsonSchema> };
}
function conforms(value: unknown, schema: JsonSchema | boolean, root: PublishedDocument): boolean {
  if (typeof schema === "boolean") return schema;
  if (schema.$ref) {
    const target = schema.$ref.split("/").slice(1).reduce<unknown>((part, name) =>
      typeof part === "object" && part !== null ? (part as Record<string, unknown>)[name] : undefined, root);
    if (!target || typeof target !== "object") return false;
    return conforms(value, target as JsonSchema, root);
  }
  if (schema.allOf && !schema.allOf.every((part) => conforms(value, part, root))) return false;
  if (schema.anyOf) return schema.anyOf.some((part) => conforms(value, part, root));
  if (schema.oneOf) return schema.oneOf.filter((part) => conforms(value, part, root)).length === 1;
  if ("const" in schema && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length && !types.some((type) => type === "null" ? value === null :
    type === "array" ? Array.isArray(value) : type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value) :
    type === "integer" ? typeof value === "number" && Number.isInteger(value) : typeof value === type)) return false;
  if (Array.isArray(value)) return !schema.items || value.every((item) => conforms(item, schema.items!, root));
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if ((schema.required ?? []).some((key) => !(key in object))) return false;
    return Object.entries(object).every(([key, item]) => schema.properties?.[key]
      ? conforms(item, schema.properties[key], root)
      : schema.additionalProperties === false ? false : true);
  }
  return true;
}

function undocumentedKey(value: unknown, schema: JsonSchema, root: PublishedDocument, path = "$" ): string | null {
  if (schema.$ref) {
    const name = schema.$ref.split("/").at(-1);
    const target = name === undefined ? undefined : root.components.schemas[name];
    return target === undefined ? path : undocumentedKey(value, target, root, path);
  }
  if (schema.anyOf) {
    let firstMissing: string | null = null;
    for (const part of schema.anyOf) {
      if (!conforms(value, part, root)) continue;
      const missing = undocumentedKey(value, part, root, path);
      if (missing === null) return null;
      firstMissing ??= missing;
    }
    return firstMissing ?? path;
  }
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((part) => conforms(value, part, root));
    const match = matches.length === 1 ? matches[0] : undefined;
    return match === undefined ? path : undocumentedKey(value, match, root, path);
  }
  if (Array.isArray(value)) {
    const itemSchema = schema.items;
    if (itemSchema === undefined) return null;
    for (const [index, item] of value.entries()) {
      const missing = undocumentedKey(item, itemSchema, root, `${path}[${index}]`);
      if (missing !== null) return missing;
    }
    return null;
  }
  if (value !== null && typeof value === "object") {
    const properties = schema.properties ?? {};
    for (const [key, item] of Object.entries(value)) {
      const child = properties[key];
      if (child === undefined) return `${path}.${key}`;
      const missing = undocumentedKey(item, child, root, `${path}.${key}`);
      if (missing !== null) return missing;
    }
  }
  return null;
}

/** Income, a refund, card spend in a billing cycle and a schedule, so every Insights report has something to say. */
function seedInsights(sqlite: Database) {
  const db = drizzle(sqlite, { schema: tables });
  db.update(tables.accounts).set({ ownerUserId: "p1" }).run();
  db.insert(tables.accounts).values({
    id: "cc1", name: "Travel Card", kind: "credit_card", ownerUserId: "p2",
    statementDay: 20, paymentDueDay: 5,
  }).run();
  db.insert(tables.categoryGroups).values({ id: "g2", name: "Earnings", isIncome: true }).run();
  db.insert(tables.categories).values({ id: "c2", groupId: "g2", name: "Salary" }).run();
  db.insert(tables.transactions).values([
    { id: "tsalary", accountId: "a1", categoryId: "c2", date: "2026-09-01", amountCents: 90_000, payeeName: "Employer" },
    { id: "trefund", accountId: "a1", categoryId: "c1", date: "2026-09-18", amountCents: 300, payeeName: "Market" },
    { id: "tcc", accountId: "cc1", categoryId: "c1", date: "2026-09-12", amountCents: -2_500, payeeName: "Cafe" },
    { id: "tjuly", accountId: "a1", categoryId: "c1", date: "2026-07-14", amountCents: -800, payeeName: "Market" },
  ]).run();
  db.insert(tables.recurrences).values({
    // Priced below Market's latest charge, so the report raises a price flag.
    id: "r1", accountId: "a1", categoryId: "c1", payeeName: "Market", amountCents: -1_000,
    cadence: "monthly", interval: 1, nextDate: "2026-10-15", anchorDay: 15,
  }).run();
}

test("seeded API responses satisfy their published mobile response schemas", async () => {
  const { app, sqlite } = seededApp();
  seedInsights(sqlite);
  try {
    const spec = await (await app.request("/api/v1/openapi.json")).json() as PublishedDocument;
    const expected = [
      "GET /api/v1/health", "GET /api/v1/users", "GET /api/v1/accounts",
      "GET /api/v1/category-groups", "GET /api/v1/categories", "GET /api/v1/payees",
      "GET /api/v1/tags", "GET /api/v1/transactions/t1",
      "GET /api/v1/transactions/search?startDate=2026-09-01&endDate=2026-09-30&totals=register",
      "GET /api/v1/overview?period=month&asOf=2026-09-26", "GET /api/v1/reports/period?startDate=2026-09-01&endDate=2026-09-30",
      "GET /api/v1/reports/history?endMonth=2026-09&months=1", "GET /api/v1/budget/plan?month=2026-09",
      "GET /api/v1/budget/month-ahead",
      "GET /api/v1/captures", "GET /api/v1/captures/cap1",
      "GET /api/v1/import/coverage?accountId=a1&fromMonth=2026-09&toMonth=2026-09",
      "GET /api/v1/reports/pace?period=month&asOf=2026-09-26",
      "GET /api/v1/reports/recurring?asOf=2026-09-26",
      "GET /api/v1/reports/merchants?startDate=2026-09-01&endDate=2026-09-30",
      "GET /api/v1/net-position?months=3",
      "GET /api/v1/reports/card-cycles?asOf=2026-09-26",
      "GET /api/v1/reports/card-costs?startDate=2026-09-01&endDate=2026-09-30",
      "GET /api/v1/reports/breakdown?startMonth=2026-08&endMonth=2026-09",
      "GET /api/v1/reports/trends?startMonth=2026-08&endMonth=2026-09",
      "GET /api/v1/reports/income-expense?startMonth=2026-08&endMonth=2026-09",
      "GET /api/v1/reports/net-worth?startMonth=2026-08&endMonth=2026-09",
      "GET /api/v1/reports/age-of-money?startMonth=2026-08&endMonth=2026-09",
    ];
    const bodies = new Map<string, unknown>();
    for (const item of expected) {
      const [method, url] = item.split(" ");
      const path = url!.split("?")[0]!.replace("/transactions/t1", "/transactions/{id}").replace("/captures/cap1", "/captures/{id}");
      const response = await app.request(url!, { method });
      expect(response.status, item).toBe(200);
      const published = spec.paths[path]?.[method!.toLowerCase()]?.responses?.["200"]?.content?.["application/json"]?.schema;
      expect(published, item).toBeDefined();
      const body = await response.json();
      expect(published && conforms(body, published, spec), `${item}: ${JSON.stringify(body)}`).toBe(true);
      expect(published ? undocumentedKey(body, published, spec) : "response schema missing", `${item} has undocumented response keys`).toBeNull();
      bodies.set(path, body);
    }
    // A conforming empty array proves little, so each Insights report must find the seeded rows.
    expect(bodies.get("/api/v1/reports/pace")).toMatchObject({
      days: expect.arrayContaining([expect.objectContaining({ date: "2026-09-26", currentCents: 3_500 })]),
    });
    expect(bodies.get("/api/v1/reports/recurring")).toMatchObject({
      upcoming: [{ recurrenceId: "r1", date: "2026-10-15" }], flags: [{ kind: "price_change", recurrenceId: "r1" }],
    });
    expect(bodies.get("/api/v1/reports/merchants")).toMatchObject({ merchants: [{ payeeName: "Cafe" }, { payeeName: "Market" }, {}] });
    expect(bodies.get("/api/v1/net-position")).toMatchObject({ accounts: expect.arrayContaining([expect.objectContaining({ id: "cc1", side: "debt" })]), months: [{}, {}, {}] });
    expect(bodies.get("/api/v1/reports/card-cycles")).toMatchObject({
      cards: [{ accountId: "cc1", cycles: expect.arrayContaining([expect.objectContaining({ spendingCents: 2_500 })]) }],
    });
    expect(bodies.get("/api/v1/reports/card-costs")).toMatchObject({ months: [{ month: "2026-09", totalCents: 0 }], cards: [] });
    expect(bodies.get("/api/v1/reports/period")).toMatchObject({ incomeCents: 90_000, spendingCents: 3_500, refundsCents: 300 });
    const db = drizzle(sqlite, { schema: tables });
    db.insert(tables.accounts).values({ id: "card", name: "Card", kind: "credit_card" }).run();
    db.insert(tables.transactions).values([
      { id: "tcard", accountId: "a1", amountCents: -500, date: "2026-09-15", payeeName: "CRED PAYMENT" },
    ]).run();
    const writes: Array<[string, string, string, unknown, number]> = [
      ["POST", "/api/v1/transactions", "/api/v1/transactions", {
        id: "t2", accountId: "a1", amountCents: -100, date: "2026-09-16",
      }, 201],
      ["PATCH", "/api/v1/transactions/t2", "/api/v1/transactions/{id}", { notes: "checked" }, 200],
      ["POST", "/api/v1/transactions/tcard/convert-to-transfer", "/api/v1/transactions/{id}/convert-to-transfer",
        { counterpartAccountId: "card" }, 200],
      ["POST", "/api/v1/import/reconcile", "/api/v1/import/reconcile", { accountId: "a1", lines: [] }, 200],
      ["POST", "/api/v1/import/confirm", "/api/v1/import/confirm", { accountId: "a1", lines: [], selectedMissingLineIds: [] }, 200],
      ["POST", "/api/v1/import/insights", "/api/v1/import/insights", {
        accountId: "a1", lines: [], acknowledgedLedgerOnlyIds: [],
        statementTotalCents: null, paymentDueDate: null, asOf: "2026-09-26",
      }, 200],
      ["POST", "/api/v1/captures/cap1/confirm", "/api/v1/captures/{id}/confirm",
        { accountId: "a1", amountCents: -100, date: "2026-09-15" }, 200],
      ["POST", "/api/v1/captures/cap2/dismiss", "/api/v1/captures/{id}/dismiss", {}, 200],
      ["DELETE", "/api/v1/transactions/t2", "/api/v1/transactions/{id}", undefined, 200],
    ];
    for (const [method, url, path, payload, status] of writes) {
      const response = await app.request(url, {
        method,
        ...(payload === undefined ? {} : {
          headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
        }),
      });
      expect(response.status, `${method} ${url}`).toBe(status);
      if (status === 201) expect(response.headers.get("location"), `${method} ${url}`).toMatch(/^\/api\/v1\/.+\/[^/]+$/);
      const published = spec.paths[path]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.["application/json"]?.schema;
      expect(published, `${method} ${url}`).toBeDefined();
      const body = await response.json();
      expect(published && conforms(body, published, spec), `${method} ${url}: ${JSON.stringify(body)}`).toBe(true);
    }
    const users = await (await app.request("/api/v1/users")).json() as { users: Array<{ id: string }> };
    expect(users.users.map(({ id }) => id)).toEqual(["p1", "p2"]);

    // A row that reads like a card payment carries the hint its detail offers.
    db.insert(tables.transactions).values([
      { id: "card-payment-schema", accountId: "a1", amountCents: -9_900, date: "2026-09-19", payeeName: "Ecom/61135935/IndiaIdeas/CRED/Ccaxismagnus" },
    ]).run();
    const detail = await app.request("/api/v1/transactions/card-payment-schema");
    expect(detail.status).toBe(200);
    const detailBody = await detail.json();
    const detailSchema = spec.paths["/api/v1/transactions/{id}"]?.get?.responses["200"]?.content?.["application/json"]?.schema;
    expect(detailSchema && conforms(detailBody, detailSchema, spec)).toBe(true);
    expect(detailSchema ? undocumentedKey(detailBody, detailSchema, spec) : "response schema missing").toBeNull();
    expect(detailBody).toMatchObject({ cardPayment: { signal: { confidence: "strong" } } });
    expect(spec.components.schemas.CardPaymentHint).toBeDefined();
  } finally {
    sqlite.close();
  }
});

test("published route-specific and shared error schemas accept real error bodies", async () => {
  const { app, sqlite } = seededApp();
  try {
    const spec = await (await app.request("/api/v1/openapi.json")).json() as PublishedDocument;
    const cases = [
      {
        method: "POST", path: "/api/v1/transactions", specPath: "/api/v1/transactions", status: 409,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "t1", accountId: "a1", amountCents: -10, date: "2026-09-15" }),
      },
      {
        method: "PATCH", path: "/api/v1/transactions/t1", specPath: "/api/v1/transactions/{id}", status: 412,
        headers: { "content-type": "application/json", "if-match": "\"stale\"" },
        body: JSON.stringify({ notes: "stale" }),
      },
    ] as const;
    for (const item of cases) {
      const response = await app.request(item.path, { method: item.method, headers: item.headers, body: item.body });
      expect(response.status, item.path).toBe(item.status);
      const body = await response.json();
      const operation = spec.paths[item.specPath]?.[item.method.toLowerCase()];
      const published = operation?.responses[String(item.status)]?.content?.["application/json"]?.schema;
      expect(published, `${item.method} ${item.path} ${item.status}`).toBeDefined();
      expect(published && conforms(body, published, spec), `${item.method} ${item.path}: ${JSON.stringify(body)}`).toBe(true);
    }
    const generic = await app.request("/api/v1/transactions", {
      method: "POST", headers: { "content-type": "application/json" }, body: "not-json",
    });
    expect(generic.status).toBe(400);
    const errorSchema = spec.components.schemas.Error;
    if (!errorSchema) throw new Error("The shared Error schema is missing");
    const genericBody = await generic.json();
    expect(conforms(genericBody, errorSchema, spec)).toBe(true);
    // A closed extension of Error must reject the shared error property.
    expect(conforms(genericBody, {
      allOf: [errorSchema, { type: "object", properties: { code: { type: "string" } }, additionalProperties: false }],
    }, spec)).toBe(false);
  } finally {
    sqlite.close();
  }
});

test("malformed JSON is a 400, never an implied empty body", async () => {
  const { app, sqlite } = seededApp();
  try {
    for (const [path, body] of [
      ["/api/v1/transactions", '{"accountId":'],
      ["/api/v1/accounts", ""],
      ["/api/v1/sms/ingest", "not json"],
      ["/api/v1/transactions/t1/convert-to-transfer", '{"counterpartAccountId":"a1"'],
      ["/api/v1/captures/cap1/dismiss", "not json"],
    ] as const) {
      const response = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body });
      expect(response.status, path).toBe(400);
      expect(await response.json(), path).toMatchObject({ code: "invalid_json" });
    }
    expect(sqlite.prepare("select id from sms_captures where id='cap1'").get()).toBeTruthy();
  } finally { sqlite.close(); }
});

test("shared real-date and month validators reject invalid input before writes", async () => {
  const { app, sqlite } = seededApp();
  try {
    for (const [method, path, body] of [
      ["POST", "/api/v1/transactions", { accountId: "a1", amountCents: -100, date: "2026-02-31" }],
      ["PATCH", "/api/v1/transactions/t1", { date: "2026-02-31" }],
      ["POST", "/api/v1/accounts/a1/reconcile", { targetBalanceCents: 0, asOf: "2026-02-31" }],
      ["POST", "/api/v1/ai/quick-entry/parse", { text: "tea 100", today: "2026-02-31", minorDigits: 2 }],
      ["POST", "/api/v1/recurrences", { accountId: "a1", amountCents: -100, cadence: "monthly", nextDate: "2026-02-31" }],
      ["POST", "/api/v1/import/reconcile", { accountId: "a1", lines: [{ lineId: "bad", importedId: "bad", date: "2026-02-31", amountCents: -100, payee: null, notes: null }] }],
      ["POST", "/api/v1/import/insights", { accountId: "a1", lines: [], acknowledgedLedgerOnlyIds: [], statementTotalCents: null, paymentDueDate: null, asOf: "2026-02-31" }],
      ["POST", "/api/v1/rules/import", { version: 1, rules: [{ name: "Bad date", triggerPayload: { match: "all", conditions: [{ field: "date", op: "is", value: "2026-02-31" }] }, actionPayload: { actions: [{ type: "set_notes", value: { mode: "replace", text: "x" } }] } }] }],
    ] as const) {
      const response = await app.request(path, {
        method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect(response.status, path).toBe(400);
      expect(await response.json(), path).toMatchObject({ code: "validation_failed" });
    }
    for (const path of ["/api/v1/budget/plan?month=2026-13", "/api/v1/budget/plan?month=0000-01"]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(400);
      expect(await response.json(), path).toMatchObject({ code: "validation_failed" });
    }
  } finally {
    sqlite.close();
  }
});

test.each([
  "/api/v1/transactions/search?limitt=1",
  "/api/v1/transactions/suggest-category?bogus=1",
  "/api/v1/budget/plan?mnth=2026-09",
  "/api/v1/tags?includeArchive=true",
  "/api/v1/rules/export?includelearned=true",
  "/api/v1/captures?bogus=1",
  "/api/v1/import/coverage?accountId=a1&unknown=1",
])("registered GET query rejects unknown keys: %s", async (path) => {
  const { app, sqlite } = seededApp();
  try {
    const response = await app.request(path);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "validation_failed" });
  } finally { sqlite.close(); }
});

test("DELETE transaction refuses unregistered query keys", async () => {
  const { app, sqlite } = seededApp();
  try {
    const response = await app.request("/api/v1/transactions/t1?bogus=1", { method: "DELETE" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "validation_failed" });
    expect(sqlite.prepare("select id from transactions where id='t1'").get()).toBeTruthy();
  } finally { sqlite.close(); }
});

test("OpenAPI 3.1 nullable responses use JSON Schema null, not nullable", async () => {
  const { app, sqlite } = seededApp();
  try {
    const response = await app.request("/api/v1/openapi.json");
    const spec = await response.json() as PublishedDocument & { openapi: string };
    expect(spec.openapi).toBe("3.1.0");
    const schema = spec.paths["/api/v1/transactions/{id}"]?.get?.responses["200"]?.content?.["application/json"]?.schema;
    expect(JSON.stringify(schema)).not.toContain('"nullable"');
  } finally { sqlite.close(); }
});

test("login routes answer in their published schemas, and no library endpoint is mounted", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  insertUsers(db, [{ id: "p1", name: "Person 1", username: "contract" }]);
  const origin = "http://localhost:5173";
  const policy = { trustedOrigins: [origin], secureCookies: false };
  const web = testWebAuth(db, policy);
  const app = createApp({ db, config: { ...seedConfig, trustProxy: false, webSession: policy }, web });
  try {
    // better-auth's endpoints are never routed, so they need no contract; src/routes/auth.ts calls two in-process.
    expect(app.routes.filter((route) => route.path.startsWith("/api/v1/auth/internal"))).toEqual([]);
    // A fixture value for this throwaway database, not a real password.
    const password = "contract test password";
    await setUserPassword(web, db, "p1", password);
    const spec = await (await app.request("/api/v1/openapi.json")).json() as PublishedDocument;
    const check = async (method: string, path: string, response: Response, status = 200) => {
      expect(response.status, `${method} ${path}`).toBe(status);
      if (status === 201) expect(response.headers.get("location"), `${method} ${path}`).toMatch(/^\/api\/v1\/.+\/[^/]+$/);
      const published = spec.paths[path]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.["application/json"]?.schema;
      expect(published, `${method} ${path}`).toBeDefined();
      const body = await response.json();
      expect(published && conforms(body, published, spec), `${method} ${path}: ${JSON.stringify(body)}`).toBe(true);
    };
    const headers = { "content-type": "application/json", origin, "sec-fetch-site": "same-origin" };
    await check("GET", "/api/v1/auth/status", await app.request("/api/v1/auth/status"));
    const login = await app.request("/api/v1/auth/login", {
      method: "POST", headers, body: JSON.stringify({ username: "contract", password }),
    });
    const cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    await check("POST", "/api/v1/auth/login", login);
    await check("GET", "/api/v1/users/me", await app.request("/api/v1/users/me", { headers: { cookie } }));
    const created = await app.request("/api/v1/keys", {
      method: "POST", headers: { ...headers, cookie }, body: JSON.stringify({ name: "Phone", scopes: ["read"], expiresInDays: 30 }),
    });
    const { key } = await created.clone().json() as { key: { id: string } };
    await check("POST", "/api/v1/keys", created, 201);
    await check("GET", "/api/v1/keys", await app.request("/api/v1/keys", { headers: { cookie } }));
    await check("DELETE", "/api/v1/keys/{id}", await app.request(`/api/v1/keys/${key.id}`, {
      method: "DELETE", headers: { ...headers, cookie },
    }));
    const changed = await app.request("/api/v1/users/me/password", {
      method: "PUT", headers: { ...headers, cookie }, body: JSON.stringify({ currentPassword: password, newPassword: `${password} two` }),
    });
    const fresh = changed.headers.getSetCookie().find((line) => line.includes("session_token="))?.split(";")[0] ?? "";
    await check("PUT", "/api/v1/users/me/password", changed);
    await check("POST", "/api/v1/auth/logout-everywhere", await app.request("/api/v1/auth/logout-everywhere", {
      method: "POST", headers: { ...headers, cookie: fresh },
    }));
    await check("POST", "/api/v1/auth/logout", await app.request("/api/v1/auth/logout", { method: "POST", headers }));
  } finally {
    sqlite.close();
  }
});

test("setup and household admin routes answer in their published schemas", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  const dataDir = mkdtempSync(join(tmpdir(), "worthnook-contract-setup-"));
  const origin = "http://localhost:5173";
  const policy = { trustedOrigins: [origin], secureCookies: false };
  const web = testWebAuth(db, policy);
  const app = createApp({ db, config: { ...seedConfig, dataDir, trustProxy: false, webSession: policy }, web });
  try {
    const spec = await (await app.request("/api/v1/openapi.json")).json() as PublishedDocument;
    const check = async (method: string, path: string, response: Response, status = 200) => {
      expect(response.status, `${method} ${path}`).toBe(status);
      if (status === 201) expect(response.headers.get("location"), `${method} ${path}`).toMatch(/^\/api\/v1\/.+\/[^/]+$/);
      const published = spec.paths[path]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.["application/json"]?.schema;
      expect(published, `${method} ${path}`).toBeDefined();
      expect(published && conforms(await response.json(), published, spec), `${method} ${path}`).toBe(true);
    };
    const headers = { "content-type": "application/json", origin };
    const password = "contract test password";
    await check("GET", "/api/v1/auth/status", await app.request("/api/v1/auth/status"));
    await check("POST", "/api/v1/auth/setup", await app.request("/api/v1/auth/setup", {
      method: "POST", headers, body: JSON.stringify({ username: "owner", name: "Owner", password }),
    }), 201);
    const login = await app.request("/api/v1/auth/login", { method: "POST", headers, body: JSON.stringify({ username: "owner", password }) });
    const cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    const session = { ...headers, cookie };
    await check("GET", "/api/v1/admin/users", await app.request("/api/v1/admin/users", { headers: { cookie } }));
    const created = await app.request("/api/v1/admin/users", {
      method: "POST", headers: session, body: JSON.stringify({ username: "member", name: "Member", password }),
    });
    const { user } = await created.clone().json() as { user: { id: string } };
    await check("POST", "/api/v1/admin/users", created, 201);
    await check("PATCH", "/api/v1/admin/users/{id}", await app.request(`/api/v1/admin/users/${user.id}`, {
      method: "PATCH", headers: session, body: JSON.stringify({ name: "Member Two" }),
    }));
    await check("POST", "/api/v1/admin/users/{id}/password", await app.request(`/api/v1/admin/users/${user.id}/password`, {
      method: "POST", headers: session, body: JSON.stringify({ password: `${password} two` }),
    }));
    expect(spec.paths["/api/v1/auth/setup"]?.post).toMatchObject({ security: [] });
    for (const [path, method] of [["/api/v1/admin/users", "get"], ["/api/v1/admin/users", "post"], ["/api/v1/admin/users/{id}", "patch"], ["/api/v1/admin/users/{id}/password", "post"]] as const) {
      expect(spec.paths[path]?.[method], `${method} ${path}`).toMatchObject({ security: [{ SessionCookie: [] }] });
    }
  } finally {
    sqlite.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("every report and net-position contract names its own summary", () => {
  const { app, sqlite } = seededApp();
  try {
    const missing = app.routes.filter((route) => route.method === "GET" &&
      (route.path.startsWith("/api/v1/reports/") || route.path === "/api/v1/net-position") &&
      !routeContract(route.method, route.path)?.summary).map((route) => route.path);
    expect([...new Set(missing)]).toEqual([]);
  } finally {
    sqlite.close();
  }
});
