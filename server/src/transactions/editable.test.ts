import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { PATCH_FIELDS, type PatchField } from "./editable.ts";

const at = 1_700_000_000_000;

type Scenario = "reconciled" | "transfer" | "transfer_reconciled_sibling" | "ordinary";

/** One fresh ledger per probe, so a refused or accepted edit never colours the next one. */
function ledger(scenario: Scenario) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values([
    { id: "a1", name: "HDFC", createdAt: at },
    { id: "a2", name: "Axis", createdAt: at },
    { id: "a3", name: "ICICI", createdAt: at },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday" }).run();
  db.insert(schema.categories).values([
    { id: "c1", name: "Groceries", groupId: "g" },
    { id: "c2", name: "Eating Out", groupId: "g" },
  ]).run();
  const base = { date: "2026-06-01", origin: "manual" as const, createdAt: at, updatedAt: at };
  if (scenario === "reconciled" || scenario === "ordinary") {
    const locked = scenario === "reconciled";
    db.insert(schema.transactions).values({
      ...base, id: "row", accountId: "a1", amountCents: -48_000, payeeName: "Blinkit", categoryId: "c1",
      cleared: locked, reconciled: locked,
    }).run();
  } else {
    const siblingLocked = scenario === "transfer_reconciled_sibling";
    db.insert(schema.transactions).values([
      { ...base, id: "row", accountId: "a1", amountCents: -10_000, transferGroupId: "pair", transferAccountId: "a2" },
      { ...base, id: "other", accountId: "a2", amountCents: 10_000, transferGroupId: "pair", transferAccountId: "a1",
        cleared: siblingLocked, reconciled: siblingLocked },
    ]).run();
  }
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig;
  return { app: createApp({ db, config }), sqlite };
}

type Row = Record<string, unknown> & { editableFields: string[] };

function change(field: PatchField, row: Row): Record<string, unknown> {
  switch (field) {
    case "accountId": return { accountId: "a3" };
    case "categoryId": return { categoryId: "c2" };
    case "payeeName": return { payeeName: "Changed" };
    case "amountCents": return { amountCents: (row.amountCents as number) * 2 };
    case "date": return { date: "2026-06-02" };
    case "occurredAt": return { occurredAt: at + 1 };
    case "notes": return { notes: "Changed" };
    case "cleared": return { cleared: !row.cleared };
    case "origin": return { origin: "statement" };
    case "originRef": return { originRef: "ref-changed" };
    case "transferAccountId": return { transferAccountId: "a3" };
    case "transferGroupId": return { transferGroupId: "another-pair" };
    case "bookingReference": return { bookingReference: "BK-1" };
    case "documentReference": return { documentReference: "DOC-1" };
    case "rewardPointsUsed": return { rewardPointsUsed: 5 };
    // The original price travels as a pair.
    case "originalAmountCents":
    case "originalCurrency": return { originalAmountCents: 1_200, originalCurrency: "USD" };
  }
}

async function read(app: ReturnType<typeof ledger>["app"]): Promise<Row> {
  const response = await app.request("/api/v1/transactions/row");
  return ((await response.json()) as { transaction: Row }).transaction;
}

/** Whether the server stored the change without force. A 409, a 422 and a silent reset all count as refused. */
async function accepts(scenario: Scenario, field: PatchField): Promise<{ accepted: boolean; editable: string[] }> {
  const { app, sqlite } = ledger(scenario);
  try {
    const before = await read(app);
    const patch = change(field, before);
    const response = await app.request("/api/v1/transactions/row", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch),
    });
    const after = await read(app);
    const stored = Object.entries(patch).every(([key, value]) => after[key] === value);
    return { accepted: response.status === 200 && stored, editable: before.editableFields };
  } finally {
    sqlite.close();
  }
}

test.each(["reconciled", "transfer", "transfer_reconciled_sibling"] as const)(
  "a %s row lists exactly the fields the server lets an edit change",
  async (scenario) => {
    for (const field of PATCH_FIELDS) {
      const { accepted, editable } = await accepts(scenario, field);
      expect({ field, editable: editable.includes(field) }).toEqual({ field, editable: accepted });
    }
  },
);

test("an ordinary row may change every field, and the list is what PATCH accepts", async () => {
  const { app, sqlite } = ledger("ordinary");
  try {
    expect((await read(app)).editableFields).toEqual([...PATCH_FIELDS]);
    const document = await (await app.request("/api/v1/openapi.json")).json() as {
      paths: Record<string, { patch?: { requestBody: { content: Record<string, { schema: { properties: Record<string, unknown> } }> } } }>;
    };
    const body = document.paths["/api/v1/transactions/{id}"]?.patch?.requestBody.content["application/json"]?.schema.properties ?? {};
    // learn, relearn and force are flags on the edit, not fields of the row.
    expect(Object.keys(body).filter((key) => !["learn", "relearn", "force"].includes(key)).sort()).toEqual([...PATCH_FIELDS].sort());
  } finally {
    sqlite.close();
  }
});

test("search carries each row's editable fields", async () => {
  const { app, sqlite } = ledger("transfer_reconciled_sibling");
  try {
    const search = await (await app.request("/api/v1/transactions/search")).json() as { transactions: Row[] };
    for (const rows of [search.transactions]) {
      expect(rows.find((row) => row.id === "row")?.editableFields).toEqual([]);
      expect(rows.find((row) => row.id === "other")?.editableFields).toEqual(
        ["notes", "bookingReference", "documentReference", "rewardPointsUsed", "originalAmountCents", "originalCurrency"],
      );
    }
  } finally {
    sqlite.close();
  }
});
