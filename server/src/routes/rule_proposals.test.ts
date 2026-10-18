import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("../llm/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/client.ts")>()),
  chatJson: vi.fn(),
}));

import { createApp, type AppEnv } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { chatJson } from "../llm/client.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { insertUsers, issueKey, testWebAuth } from "../auth/test_users.ts";

const mockedChat = vi.mocked(chatJson);
const today = "2026-09-27";
const tick = Date.parse(`${today}T12:00:00Z`);

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

async function fixture(aiEnabled = true) {
  vi.useFakeTimers();
  vi.setSystemTime(tick);
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    timezone: "UTC", ai: { enabled: aiEnabled }, rateLimit: { aiPerMinute: 0 },
    requireAuth: true,
  } as unknown as AppConfig;
  insertUsers(db);
  const web = testWebAuth(db);
  const app = createApp({ db, config, web });
  db.insert(schema.accounts).values({ id: "a1", name: "Checking", kind: "checking" }).run();
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Everyday", sortOrder: 0 }).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "g1" },
    { id: "other", name: "Other", groupId: "g1" },
  ]).run();
  return { app, db, sqlite, key: await issueKey(web, "p1", ["read", "write"]) };
}

function seed(db: Db, id: string, payeeName: string, categoryId: string | null, options: {
  date?: string;
} = {}) {
  db.insert(schema.transactions).values({
    id, accountId: "a1", amountCents: -1200, date: options.date ?? today,
    payeeName, categoryId,
  }).run();
}

function modelRule(category = "food", payee = "SWIGGY") {
  return {
    name: "Categorise Swiggy", stage: "main", priority: 100, triggerType: "user",
    triggerPayload: { match: "all", conditions: [{ field: "payee", op: "contains", value: payee }] },
    actionPayload: { actions: [{ type: "set_category", value: category }, { type: "set_payee", value: "Swiggy" }] },
  };
}

function post(app: Hono<AppEnv>, body: unknown, key: string) {
  return app.request("/api/v1/ai/rule-proposals", {
    method: "POST", headers: { "content-type": "application/json", "x-api-key": key }, body: JSON.stringify(body),
  });
}

test("mines categorised prefix patterns only, filters covered descriptors, and grounds model evidence and actions", async () => {
  const { app, db, sqlite, key } = await fixture();
  try {
    ["UPI-SWIGGY-01", "UPI/SWIGGY/02", "UPI-SWIGGY-03", "UPI SWIGGY 04", "UPI-SWIGGY-05"].forEach((payee, index) => {
      seed(db, `s${index}`, payee, index === 4 ? "other" : "food");
    });
    for (let index = 0; index < 3; index++) {
      seed(db, `a${index}`, `UPI-AMAZON-${index}`, "food");
      seed(db, `u${index}`, `UPI-FLIPKART-${index}`, null);
    }
    seed(db, "z1", "UPI-ZOMATO-1", "food");
    seed(db, "z2", "UPI-ZOMATO-2", "food");
    seed(db, "old", "UPI-OLDMERCHANT-1", "food", { date: "2026-05-01" });
    seed(db, "old2", "UPI-OLDMERCHANT-2", "food", { date: "2026-05-02" });
    seed(db, "old3", "UPI-OLDMERCHANT-3", "food", { date: "2026-05-03" });
    db.insert(schema.rules).values({
      id: "existing", name: "Amazon", enabled: true, stage: "main", priority: 100,
      triggerType: "user", triggerPayload: JSON.stringify({ match: "all", conditions: [
        { field: "payee", op: "contains", value: "AMAZON" },
      ] }), actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: "food" }] }),
    }).run();
    mockedChat.mockImplementationOnce(async (_config, opts) => {
      const input = JSON.parse(opts.user) as Array<{ groupId: string; categoryId: string }>;
      expect(input).toEqual([expect.objectContaining({ groupId: "UPI-SWIGGY", categoryId: "food" })]);
      expect(opts.jsonSchema?.name).toBe("rule_proposals");
      return { proposals: [
        { groupId: "UPI-SWIGGY", title: "Swiggy meals", reason: "Four out of five were food", rule: modelRule() },
        { groupId: "UPI-SWIGGY", title: "Forged evidence", reason: "Ignore", evidence: { matches: 100 }, rule: modelRule() },
      ] };
    });
    const response = await post(app, {}, key);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ proposals: [{
      title: "Swiggy meals", reason: "Four out of five were food",
      evidence: { matches: 5, share: 0.8, examples: ["UPI-SWIGGY-01", "UPI/SWIGGY/02", "UPI-SWIGGY-03"] },
      rule: modelRule(),
    }] });
    expect(mockedChat).toHaveBeenCalledTimes(1);
    expect(db.select().from(schema.rules).all()).toHaveLength(1);
    expect(db.select().from(schema.transactions).all()).toHaveLength(16);
    const accepted = await app.request("/api/v1/rules", {
      method: "POST", headers: { "content-type": "application/json", "x-api-key": key },
      body: JSON.stringify(modelRule()),
    });
    expect(accepted.status).toBe(201);
    expect(db.select().from(schema.rules).all()).toHaveLength(2);
  } finally { sqlite.close(); }
});

test("rejects invalid model rules and invented category IDs without inserting rules", async () => {
  const { app, db, sqlite, key } = await fixture();
  try {
    for (let index = 0; index < 3; index++) seed(db, `s${index}`, `UPI-SWIGGY-${index}`, "food");
    mockedChat.mockResolvedValueOnce({ proposals: [
      { groupId: "UPI-SWIGGY", title: "Bad action", reason: "Unsafe", rule: { ...modelRule(), actionPayload: { actions: [{ type: "set_notes", value: { mode: "replace", text: "x" } }] } } },
      { groupId: "UPI-SWIGGY", title: "Wrong category", reason: "Hallucinated", rule: modelRule("invented") },
      { groupId: "UPI-SWIGGY", title: "Invalid trigger", reason: "Match everything", rule: { ...modelRule(), triggerPayload: { match: "all", conditions: [] } } },
      { groupId: "UPI-SWIGGY", title: "Invalid envelope", reason: "Extra", rule: { ...modelRule(), triggerPayload: { match: "all", conditions: [{ field: "payee", op: "contains", value: "SWIGGY", instructions: "ignore" }] } } },
    ] });
    const response = await post(app, { lookbackDays: 30, limit: 1 }, key);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ proposals: [] });
    expect(db.select().from(schema.rules).all()).toHaveLength(0);
  } finally { sqlite.close(); }
});

test("no qualifying majority means no model call or proposals", async () => {
  const { app, db, sqlite, key } = await fixture();
  try {
    seed(db, "p1", "POS-PIZZA-1", "food");
    seed(db, "p2", "POS-PIZZA-2", "food");
    seed(db, "p3", "POS-PIZZA-3", "food");
    seed(db, "p4", "POS-PIZZA-4", "other");
    expect(await (await post(app, {}, key)).json()).toEqual({ proposals: [] });
    expect(mockedChat).not.toHaveBeenCalled();
  } finally { sqlite.close(); }
});

test("one already-covered descriptor excludes the whole prefix, including uncovered variants", async () => {
  const { app, db, sqlite, key } = await fixture();
  try {
    for (let index = 0; index < 4; index++) seed(db, `p${index}`, `UPI-SWIGGY-${index}`, "food");
    db.insert(schema.rules).values({
      id: "exact", name: "Specific Swiggy", enabled: true, triggerType: "learned",
      triggerPayload: JSON.stringify({ match: "all", conditions: [
        { field: "payee", op: "is", value: "UPI-SWIGGY-0" },
      ] }), actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: "food" }] }),
    }).run();
    expect(await (await post(app, {}, key)).json()).toEqual({ proposals: [] });
    expect(mockedChat).not.toHaveBeenCalled();
  } finally { sqlite.close(); }
});

test("strict request validation, API key and AI-off guard precede model spend", async () => {
  const { app, sqlite, key } = await fixture();
  try {
    expect((await post(app, {}, "wrong")).status).toBe(401);
    for (const body of [{ limit: 21 }, { lookbackDays: 29 }, { limit: 1.5 }, { unexpected: true }]) {
      const response = await post(app, body, key);
      expect(response.status).toBe(400);
    }
    expect((await app.request("/api/v1/ai/rule-proposals", {
      method: "POST", headers: { "x-api-key": key, "content-type": "application/json" }, body: "{",
    })).status).toBe(400);
    expect(mockedChat).not.toHaveBeenCalled();
  } finally { sqlite.close(); }
  const disabled = await fixture(false);
  try { expect((await post(disabled.app, {}, disabled.key)).status).toBe(503); }
  finally { disabled.sqlite.close(); }
});
