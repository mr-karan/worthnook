import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import { insertUsers } from "../auth/test_users.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";

/** The original price is an annotation: `amountCents` stays what the bank billed. */

let db: Db;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, defaultCurrency: "INR", currencyMinorDigits: 2,
    timezone: "Asia/Kolkata" } as unknown as AppConfig;
  app = createApp({ db, config });
  seedPlanCurrency(db, "INR", 2);
  insertUsers(db, [{ id: "p1", name: "Asha", username: "asha" }]);
  db.insert(schema.accounts).values({ id: "card", name: "HDFC Regalia", kind: "credit_card" }).run();
});

function send(method: string, path: string, body: unknown) {
  return app.request(`/api/v1${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

const ramen = { id: "ramen", accountId: "card", amountCents: -1_982_00, date: "2026-06-10", payeeName: "Ichiran",
  originalAmountCents: 3_500, originalCurrency: "JPY" };

test("a JPY price is stored beside the rupees the bank billed, and no total moves", async () => {
  const withoutOriginal = await send("POST", "/transactions", { ...ramen, id: "plain", originalAmountCents: undefined, originalCurrency: undefined });
  expect(withoutOriginal.status).toBe(201);
  const before = await (await app.request("/api/v1/reports/period?startDate=2026-06-01&endDate=2026-06-30")).json() as Record<string, number>;

  const created = await send("POST", "/transactions", ramen);
  expect(created.status).toBe(201);
  const { transaction } = await created.json() as { transaction: Record<string, unknown> };
  expect(transaction).toMatchObject({ amountCents: -1_982_00, planAmountCents: -1_982_00, originalAmountCents: 3_500, originalCurrency: "JPY" });

  const after = await (await app.request("/api/v1/reports/period?startDate=2026-06-01&endDate=2026-06-30")).json() as Record<string, number>;
  expect(after.spendingCents).toBe((before.spendingCents ?? 0) - ramen.amountCents);
  const overview = await (await app.request("/api/v1/overview?asOf=2026-06-30")).json() as { flows: { spendingCents: number } };
  expect(overview.flows.spendingCents).toBe(2 * -ramen.amountCents);
});

test("the currency's decimal scale is frozen the first time it appears and published to clients", async () => {
  await send("POST", "/transactions", ramen);
  expect(db.select().from(schema.currencies).all()).toEqual([
    expect.objectContaining({ code: "INR", minorDigits: 2 }), expect.objectContaining({ code: "JPY", minorDigits: 0 }),
  ]);
  const users = await (await app.request("/api/v1/users")).json() as { currencies: Array<{ code: string; minorDigits: number }> };
  expect(users.currencies).toEqual([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }]);
  await send("POST", "/transactions", { ...ramen, id: "kwd", originalAmountCents: 12_345, originalCurrency: "KWD" });
  const again = await (await app.request("/api/v1/users")).json() as { currencies: Array<{ code: string; minorDigits: number }> };
  expect(again.currencies.map((row) => [row.code, row.minorDigits])).toEqual([["INR", 2], ["JPY", 0], ["KWD", 3]]);
});

test("an original in the account's own currency, half a pair, or a lower-case code is refused", async () => {
  const same = await send("POST", "/transactions", { ...ramen, originalCurrency: "INR" });
  expect(same.status).toBe(422);
  expect(await same.json()).toMatchObject({ code: "projection_invalid", error: expect.stringContaining("must differ from the account currency") });

  const half = await send("POST", "/transactions", { ...ramen, originalAmountCents: undefined });
  expect(half.status).toBe(422);
  expect(await half.json()).toMatchObject({ code: "projection_invalid", error: expect.stringContaining("together") });

  const lower = await send("POST", "/transactions", { ...ramen, originalCurrency: "jpy" });
  expect(lower.status).toBe(400);
  const zero = await send("POST", "/transactions", { ...ramen, originalAmountCents: 0 });
  expect(zero.status).toBe(400);
  expect(db.select().from(schema.transactions).all()).toEqual([]);
});

test("a reconciled row accepts the annotation but still refuses to change its amount", async () => {
  await send("POST", "/transactions", { ...ramen, originalAmountCents: undefined, originalCurrency: undefined });
  db.update(schema.transactions).set({ cleared: true, reconciled: true }).where(eq(schema.transactions.id, "ramen")).run();

  const annotate = await send("PATCH", "/transactions/ramen", { originalAmountCents: 3_500, originalCurrency: "JPY" });
  expect(annotate.status).toBe(200);
  expect(await annotate.json()).toMatchObject({ transaction: { originalAmountCents: 3_500, originalCurrency: "JPY", amountCents: -1_982_00 } });

  const money = await send("PATCH", "/transactions/ramen", { amountCents: -1 });
  expect(money.status).toBe(409);
  const clear = await send("PATCH", "/transactions/ramen", { originalAmountCents: null, originalCurrency: null });
  expect(clear.status).toBe(200);
});

test("capture confirm and statement lines carry the original price onto the new row", async () => {
  db.insert(schema.smsCaptures).values({ id: "cap", sender: "HDFCBK", body: "JPY 3500 spent on card", sourceRef: "ref-1",
    receivedAt: 1, status: "pending" }).run();
  const confirmed = await send("POST", "/captures/cap/confirm", { accountId: "card", amountCents: -1_982_00, date: "2026-06-10",
    originalAmountCents: 3_500, originalCurrency: "JPY" });
  expect(confirmed.status).toBe(200);
  expect(await confirmed.json()).toMatchObject({ transaction: { originalAmountCents: 3_500, originalCurrency: "JPY" } });

  const line = { lineId: "l1", importedId: "stmt:l1", date: "2026-06-12", amountCents: -990_00, payee: "Don Quijote", notes: null,
    originalAmountCents: 1_750, originalCurrency: "JPY" };
  const imported = await send("POST", "/import/confirm", { accountId: "card", lines: [line], selectedMissingLineIds: ["l1"] });
  expect(imported.status).toBe(200);
  const stored = db.select().from(schema.transactions).where(eq(schema.transactions.originRef, "stmt:l1")).get();
  expect(stored).toMatchObject({ amountCents: -990_00, originalAmountCents: 1_750, originalCurrency: "JPY" });
});

test("a client asks the server for the scale of a currency before the ledger has met it", async () => {
  const get = async (code: string) => (await app.request(`/api/v1/currencies/${code}`)).json();
  expect(await get("JPY")).toEqual({ code: "JPY", minorDigits: 0, frozen: false });
  expect(await get("KWD")).toEqual({ code: "KWD", minorDigits: 3, frozen: false });
  expect(await get("INR")).toEqual({ code: "INR", minorDigits: 2, frozen: true });
  expect(db.select().from(schema.currencies).all()).toEqual([expect.objectContaining({ code: "INR" })]);
  await send("POST", "/transactions", ramen);
  expect(await get("JPY")).toEqual({ code: "JPY", minorDigits: 0, frozen: true });
  expect((await app.request("/api/v1/currencies/jpy")).status).toBe(400);
});
