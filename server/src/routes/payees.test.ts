import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { addDays, todayInTimezone } from "../time.ts";

test("entry suggestions put frequent payee and account pairs first, then recent payees, from counted spending only", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const today = todayInTimezone("UTC");
  const day = (offset: number) => addDays(today, -offset);
  db.insert(schema.accounts).values([
    { id: "card", name: "HDFC Card" },
    { id: "bank", name: "Savings" },
    { id: "old", name: "Closed", archived: true },
  ]).run();
  let n = 0;
  const row = (payeeName: string | null, date: string, fields: Partial<typeof schema.transactions.$inferInsert> = {}) =>
    ({ id: `t${n++}`, accountId: "card", payeeName, amountCents: -10_000, date, ...fields });
  db.insert(schema.transactions).values([
    row("Swiggy", day(1)), row("swiggy ", day(3)), row("Swiggy", day(5)),
    row("Uber", day(2), { accountId: "bank" }), row("Uber", day(4), { accountId: "bank" }),
    row("Bookshop", day(0)),
    // Old pairs, transfers, refunds, archived accounts and blank payees are not suggestions.
    row("Ancient", day(200)), row("Ancient", day(201)),
    row("Mover", day(0), { transferGroupId: "g", transferAccountId: "bank", categoryId: null }),
    row("Refunder", day(0), { amountCents: 5_000, categoryId: null }),
    row("Gone", day(0), { accountId: "old" }), row("Gone", day(1), { accountId: "old" }),
    row("  ", day(0)), row(null, day(0)),
  ]).run();
  const config = { ai: { enabled: false }, timezone: "UTC", rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig;
  try {
    const response = await createApp({ db, config }).request("/api/v1/payees/suggestions");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ suggestions: [
      { kind: "frequent", text: "Swiggy HDFC Card", payeeName: "Swiggy", accountId: "card" },
      { kind: "frequent", text: "Uber Savings", payeeName: "Uber", accountId: "bank" },
      { kind: "recent", text: "Bookshop", payeeName: "Bookshop", accountId: null },
      { kind: "recent", text: "Ancient", payeeName: "Ancient", accountId: null },
    ] });
  } finally {
    sqlite.close();
  }
});

test("the payee list is bounded: most used first, a limit, a name filter, and truncated says more exist", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values({ id: "card", name: "Card" }).run();
  let n = 0;
  const rows = (payeeName: string, count: number) => Array.from({ length: count }, () =>
    ({ id: `p${n++}`, accountId: "card", payeeName, amountCents: -100, date: "2026-09-01" }));
  db.insert(schema.transactions).values([...rows("Swiggy", 3), ...rows("Uber", 2), ...rows("Rare Bookshop", 1)]).run();
  const app = createApp({ db, config: { ai: { enabled: false }, timezone: "UTC", rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig });
  const read = async (query: string) => {
    const response = await app.request(`/api/v1/payees${query}`);
    expect(response.status, query).toBe(200);
    return await response.json() as { payees: Array<{ name: string; useCount: number }>; truncated: boolean };
  };
  try {
    expect(await read("")).toEqual({ payees: [{ name: "Swiggy", useCount: 3 }, { name: "Uber", useCount: 2 }, { name: "Rare Bookshop", useCount: 1 }], truncated: false });
    expect(await read("?limit=2")).toEqual({ payees: [{ name: "Swiggy", useCount: 3 }, { name: "Uber", useCount: 2 }], truncated: true });
    expect(await read("?query=book&limit=1")).toEqual({ payees: [{ name: "Rare Bookshop", useCount: 1 }], truncated: false });
    for (const bad of ["?limit=0", "?limit=1001", "?limit=x", "?bogus=1"]) {
      expect((await app.request(`/api/v1/payees${bad}`)).status, bad).toBe(400);
    }
  } finally {
    sqlite.close();
  }
});
