import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const dataDir = mkdtempSync(join(tmpdir(), "worthnook-rules-"));
  tmpDirs.push(dataDir);
  const config = {
    dataDir,
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

const at = 1_700_000_000_000;

function addUserRule(db: Db, id: string, payee: string, categoryId: string) {
  db.insert(schema.rules)
    .values({
      id,
      name: `User: ${payee}`,
      enabled: true,
      stage: "main",
      priority: 100,
      triggerType: "user",
      triggerPayload: JSON.stringify({
        match: "all",
        conditions: [{ field: "payee", op: "contains", value: payee }],
      }),
      actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: categoryId }] }),
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function addLearnedRule(db: Db, id: string, payee: string, categoryId: string) {
  db.insert(schema.rules)
    .values({
      id,
      name: `Learned: ${payee}`,
      enabled: true,
      stage: "main",
      priority: 100,
      triggerType: "learned",
      triggerPayload: JSON.stringify({
        match: "all",
        conditions: [{ field: "payee", op: "is", value: payee.toLowerCase() }],
      }),
      actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: categoryId }] }),
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

test("export omits learned rules by default and includes them on request", async () => {
  const { app, db } = makeApp();
  addUserRule(db, "rule-user", "blink", "cat-groc");
  addLearnedRule(db, "rule-learned", "Zomato", "cat-food");

  const res = await app.request("/api/v1/rules/export");
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    version: number;
    rules: Array<{ id: string; triggerType: string }>;
  };
  expect(body.version).toBe(1);
  expect(body.rules.map((r) => r.id)).toEqual(["rule-user"]);

  const withLearned = await app.request("/api/v1/rules/export?includeLearned=true");
  const wl = (await withLearned.json()) as { rules: Array<{ id: string }> };
  expect(wl.rules.map((r) => r.id).sort()).toEqual(["rule-learned", "rule-user"]);
});

test("export -> import round-trips user rules into a fresh install", async () => {
  const source = makeApp();
  addUserRule(source.db, "rule-user", "blink", "cat-groc");
  addLearnedRule(source.db, "rule-learned", "Zomato", "cat-food");

  const exportRes = await source.app.request("/api/v1/rules/export");
  const exported = (await exportRes.json()) as { rules: unknown[] };
  expect(exported.rules).toHaveLength(1);

  const target = makeApp();
  const importRes = await target.app.request("/api/v1/rules/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(exported),
  });
  expect(importRes.status).toBe(200);
  const imported = (await importRes.json()) as {
    imported: number;
    rules: Array<{ id: string; triggerType: string; actionPayload: unknown }>;
  };
  expect(imported.imported).toBe(1);
  expect(imported.rules[0]?.id).toBe("rule-user");

  const rows = target.db.select().from(schema.rules).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]?.id).toBe("rule-user");
  expect(rows[0]?.triggerType).toBe("user");
});

test("import rejects a malformed payload with 400", async () => {
  const { app } = makeApp();
  const res = await app.request("/api/v1/rules/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      version: 1,
      rules: [{ name: "bad", triggerPayload: { nope: true }, actionPayload: { actions: [] } }],
    }),
  });
  expect(res.status).toBe(400);
});

test("sparse rule edits preserve all create defaults and learned identity", async () => {
  const { app, db } = makeApp();
  addLearnedRule(db, "learned", "Coffee", "food");
  db.update(schema.rules).set({ enabled: false, stage: "pre", priority: 5 }).run();
  const patch = await app.request("/api/v1/rules/learned", {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Renamed" }),
  });
  expect(patch.status).toBe(200);
  expect(await patch.json()).toMatchObject({ rule: {
    name: "Renamed", enabled: false, stage: "pre", priority: 5, triggerType: "learned",
  } });
  const toggle = await app.request("/api/v1/rules/learned", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: '{"enabled":true}',
  });
  expect(toggle.status).toBe(200);
  expect(await toggle.json()).toMatchObject({ rule: { enabled: true, stage: "pre", priority: 5, triggerType: "learned" } });
});
