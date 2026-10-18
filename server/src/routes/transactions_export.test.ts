import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import { configureSqliteConnection, type Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { formatMinorUnits } from "../transactions/export_csv.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";

function makeApp(currencyCode = "INR", minorDigits = 2) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  seedPlanCurrency(db, currencyCode, minorDigits);
  db.insert(schema.accounts).values([
    { id: "bank", name: "Bank" },
    { id: "card", name: "Card", kind: "credit_card" },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Needs" }).run();
  db.insert(schema.categories).values({ id: "food", groupId: "g1", name: "Food" }).run();
  db.insert(schema.tags).values({ id: "trip", name: "Trip" }).run();
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig;
  return { app: createApp({ db, config }), db, sqlite };
}

type Row = typeof schema.transactions.$inferInsert;
function addTxn(db: Db, row: Partial<Row> & { id: string }) {
  db.insert(schema.transactions).values({
    accountId: "bank", amountCents: -100, date: "2026-07-15", createdAt: 1_700_000_000_000, ...row,
  }).run();
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; }
    else field += ch;
  }
  expect(quoted).toBe(false);
  expect(field).toBe("");
  return rows;
}

async function exportRows(app: ReturnType<typeof makeApp>["app"], query: string) {
  const response = await app.request(`/api/v1/transactions/export.csv?${query}`);
  expect(response.status, await response.clone().text()).toBe(200);
  const [header = [], ...rows] = parseCsv(await response.text());
  return rows.map((cells) => Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ""])));
}

async function searchIds(app: ReturnType<typeof makeApp>["app"], query: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const page = new URLSearchParams(query);
    page.set("limit", "200");
    if (cursor) page.set("cursor", cursor);
    const body = await (await app.request(`/api/v1/transactions/search?${page}`)).json() as {
      transactions: Array<{ id: string }>; nextCursor: string | null;
    };
    ids.push(...body.transactions.map((row) => row.id));
    cursor = body.nextCursor;
  } while (cursor !== null);
  return ids;
}

test("the export holds exactly the rows and order the register search returns", async () => {
  const { app, db, sqlite } = makeApp();
  try {
    for (let i = 0; i < 260; i++) {
      addTxn(db, {
        id: `t${String(i).padStart(3, "0")}`,
        date: `2026-07-${String(1 + (i % 28)).padStart(2, "0")}`,
        createdAt: 1_700_000_000_000 + i,
        accountId: i % 3 === 0 ? "card" : "bank",
        amountCents: i % 5 === 0 ? 2500 : -100 - i,
        categoryId: i % 2 === 0 ? "food" : null,
        payeeName: i % 4 === 0 ? "Corner Cafe" : "Grocer",
      });
    }
    db.insert(schema.transactionTags).values([{ transactionId: "t004", tagId: "trip" }, { transactionId: "t009", tagId: "trip" }]).run();
    for (const query of [
      "startDate=2026-07-01&endDate=2026-07-31",
      "startDate=2026-07-05&endDate=2026-07-20&query=cafe",
      "accountId=card&filterFlow=out&filterGrouping=month",
      "categoryId=food&excludeUncategorised=true",
      "uncategorised=true",
      "tagId=trip",
      "minAmountCents=-150&maxAmountCents=-120&filterStatus=uncleared",
    ]) {
      const expected = await searchIds(app, query);
      expect(expected.length, query).toBeGreaterThan(0);
      expect((await exportRows(app, query)).map((row) => row.id), query).toEqual(expected);
    }
    expect((await exportRows(app, "")).length).toBe(260);
  } finally { sqlite.close(); }
});

test("rows keep transfers and name them", async () => {
  const { app, db, sqlite } = makeApp();
  try {
    addTxn(db, { id: "canon", amountCents: -1250, categoryId: "food", payeeName: "Market", notes: "weekly",
      cleared: true, origin: "sms", originRef: "sms:ref:1",
      bookingReference: "FZ4R4P", documentReference: "QLSSHHND", rewardPointsUsed: 40 });
    addTxn(db, { id: "out", amountCents: -5000, transferAccountId: "card", transferGroupId: "tg", origin: "transfer" });
    addTxn(db, { id: "in", accountId: "card", amountCents: 5000, transferAccountId: "bank", transferGroupId: "tg", origin: "transfer" });
    db.insert(schema.transactionTags).values({ transactionId: "canon", tagId: "trip" }).run();
    const rows = new Map((await exportRows(app, "startDate=2026-07-01&endDate=2026-07-31")).map((row) => [row.id, row]));
    expect(rows.size).toBe(3);
    expect(rows.get("canon")).toEqual({
      date: "2026-07-15", account: "Bank", payee: "Market", category: "Food", category_group: "Needs",
      amount: "-12.50", amount_minor: "-1250", currency: "INR", notes: "weekly", tags: "Trip",
      cleared: "true", reconciled: "false",
      origin: "sms", origin_ref: "sms:ref:1", transfer: "", booking_reference: "FZ4R4P",
      document_reference: "QLSSHHND", reward_points_used: "40", plan_amount_minor: "-1250",
      original_amount_minor: "", original_currency: "", id: "canon",
    });
    expect(rows.get("out")?.transfer).toBe("Card");
    expect(rows.get("in")?.transfer).toBe("Bank");
  } finally { sqlite.close(); }
});

test("text with commas, quotes and line breaks is quoted per RFC 4180", async () => {
  const { app, db, sqlite } = makeApp();
  try {
    const payee = 'Shop, "Best" Ltd';
    const notes = "line one\nline two\r\nline three";
    addTxn(db, { id: "q", payeeName: payee, notes });
    const response = await app.request("/api/v1/transactions/export.csv");
    const text = await response.text();
    expect(text).toContain('"Shop, ""Best"" Ltd"');
    expect(text).toContain('"line one\nline two\r\nline three"');
    const [row] = await exportRows(app, "");
    expect(row?.payee).toBe(payee);
    expect(row?.notes).toBe(notes);
  } finally { sqlite.close(); }
});

test("text that a spreadsheet would run as a formula is written as a literal", async () => {
  const { app, db, sqlite } = makeApp();
  try {
    const hostile = ["=HYPERLINK(\"http://example.invalid\")", "+1+1", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd"];
    hostile.forEach((text, index) => addTxn(db, {
      id: `x${index}`, createdAt: 1_700_000_000_000 - index, payeeName: text, notes: text,
      bookingReference: text, amountCents: -123456,
    }));
    const rows = await exportRows(app, "");
    expect(rows.map((row) => row.payee)).toEqual(hostile.map((text) => `'${text}`));
    expect(rows.map((row) => row.notes)).toEqual(hostile.map((text) => `'${text}`));
    expect(rows.map((row) => row.booking_reference)).toEqual(hostile.map((text) => `'${text}`));
    // Server-written numbers keep their sign; a leading minus there is not a formula.
    expect(new Set(rows.map((row) => row.amount))).toEqual(new Set(["-1234.56"]));
    expect(new Set(rows.map((row) => row.amount_minor))).toEqual(new Set(["-123456"]));
  } finally { sqlite.close(); }
});

test.each([
  ["KWD", 3, [[-1234567, "-1234.567"], [5, "0.005"], [-40, "-0.040"]]],
  ["JPY", 0, [[-1234, "-1234"], [0, "0"], [7, "7"]]],
] as const)("amounts use the household's %s scale", async (currency, digits, cases) => {
  const { app, db, sqlite } = makeApp(currency, digits);
  try {
    cases.forEach(([amountCents], index) => addTxn(db, { id: `a${index}`, createdAt: 1_700_000_000_000 - index, amountCents }));
    const rows = await exportRows(app, "");
    expect(rows.map((row) => [Number(row.amount_minor), row.amount, row.currency]))
      .toEqual(cases.map(([minor, major]) => [minor, major, currency]));
  } finally { sqlite.close(); }
});

/** A WAL ledger file, as production runs it, with 450 rows: three search pages, newest first. */
function makeFileApp() {
  const dir = mkdtempSync(join(tmpdir(), "worthnook-export-"));
  const sqlite = new Database(join(dir, "ledger.db"));
  configureSqliteConnection(sqlite);
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  seedPlanCurrency(db, "INR", 2);
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  for (let i = 0; i < 450; i++) {
    addTxn(db, { id: `t${String(i).padStart(3, "0")}`, date: `2026-07-${String(2 + Math.floor(i / 20)).padStart(2, "0")}`, createdAt: 1_700_000_000_000 + i });
  }
  const app = createApp({ db, config: { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig });
  const cleanup = () => {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  };
  // A read transaction still open on another connection pins its snapshot, so
  // a checkpoint after a fresh write cannot copy that write into the file.
  let writes = 0;
  const readerOpen = () => {
    writes += 1;
    db.update(schema.transactions).set({ notes: `write ${writes}` }).where(eq(schema.transactions.id, "t001")).run();
    const result = sqlite.query<{ log: number; checkpointed: number }, []>("PRAGMA wal_checkpoint(PASSIVE)").get();
    return result !== null && result.checkpointed < result.log;
  };
  return { app, db, cleanup, readerOpen };
}

test("an export closes its snapshot on completion, client abort and a refused filter", async () => {
  const { app, cleanup, readerOpen } = makeFileApp();
  try {
    expect(readerOpen()).toBe(false);
    const complete = await app.request("/api/v1/transactions/export.csv");
    expect(readerOpen()).toBe(true);
    await complete.text();
    expect(readerOpen()).toBe(false);

    const aborted = await app.request("/api/v1/transactions/export.csv");
    const reader = aborted.body?.getReader();
    if (!reader) throw new Error("export has no body");
    await reader.read();
    expect(readerOpen()).toBe(true);
    await reader.cancel();
    expect(readerOpen()).toBe(false);

    expect((await app.request("/api/v1/transactions/export.csv?startDate=2026-02-30")).status).toBe(400);
    expect(readerOpen()).toBe(false);
  } finally { cleanup(); }
});

test("a HEAD request on the export answers headers and holds no snapshot", async () => {
  const { app, cleanup, readerOpen } = makeFileApp();
  try {
    expect(readerOpen()).toBe(false);
    // Hono serves HEAD through the GET handler and drops the body without
    // cancelling it, so a stream opened here would never close.
    const head = await app.request("/api/v1/transactions/export.csv?startDate=2026-07-01", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(head.headers.get("content-disposition")).toBe('attachment; filename="worthnook-2026-07-01-all.csv"');
    expect(head.body).toBeNull();
    expect(readerOpen()).toBe(false);

    expect((await app.request("/api/v1/transactions/export.csv?startDate=2026-02-30", { method: "HEAD" })).status)
      .toBe(400);
    expect(readerOpen()).toBe(false);
  } finally { cleanup(); }
});

test("an export reads one snapshot while a ledger write moves rows mid-download", async () => {
  const { app, db, cleanup } = makeFileApp();
  try {
    const response = await app.request("/api/v1/transactions/export.csv");
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("export has no body");
    const decoder = new TextDecoder();
    let text = "";
    const first = await reader.read();
    text += decoder.decode(first.value);
    expect(text).toContain("t449");

    // An exported row moves behind the cursor, and an unread row ahead of it.
    const moved = await app.request("/api/v1/transactions/t449", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: "2026-07-01" }),
    });
    expect(moved.status).toBe(200);
    const jumped = await app.request("/api/v1/transactions/t000", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: "2026-07-31" }),
    });
    expect(jumped.status).toBe(200);

    for (let next = await reader.read(); !next.done; next = await reader.read()) text += decoder.decode(next.value);
    const [header = [], ...rows] = parseCsv(text);
    const ids = rows.map((cells) => cells[header.indexOf("id")]);
    expect(ids).toHaveLength(450);
    expect(new Set(ids).size).toBe(450);
    // The export shows the ledger as it was when the download began.
    expect(ids[0]).toBe("t449");
    expect(ids.at(-1)).toBe("t000");
    expect(db.select().from(schema.transactions).where(eq(schema.transactions.id, "t449")).get()?.date).toBe("2026-07-01");
  } finally { cleanup(); }
});

test("formatMinorUnits never goes through a float", () => {
  expect(formatMinorUnits(Number.MAX_SAFE_INTEGER, 2)).toBe("90071992547409.91");
  expect(formatMinorUnits(-1, 2)).toBe("-0.01");
  expect(formatMinorUnits(100, 2)).toBe("1.00");
});

test("the download is named for its window and served as CSV", async () => {
  const { app, sqlite } = makeApp();
  try {
    const response = await app.request("/api/v1/transactions/export.csv?startDate=2026-07-01&endDate=2026-07-31");
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="worthnook-2026-07-01-2026-07-31.csv"');
    expect(await response.text()).toBe(
      "date,account,payee,category,category_group,amount,amount_minor,currency,notes,tags,cleared,reconciled,origin,origin_ref,transfer,booking_reference,document_reference,reward_points_used,plan_amount_minor,original_amount_minor,original_currency,id\r\n",
    );
    const spec = await (await app.request("/api/v1/openapi.json")).json() as {
      paths: Record<string, { get?: { responses: Record<string, { content?: Record<string, unknown> }> } }>;
    };
    expect(Object.keys(spec.paths["/api/v1/transactions/export.csv"]?.get?.responses["200"]?.content ?? {})).toEqual(["text/csv"]);
  } finally { sqlite.close(); }
});

test.each([
  ["an unknown key", "bogus=1", "validation_failed"],
  ["a paging cursor", "cursor=abc", "validation_failed"],
  ["a page limit", "limit=10", "validation_failed"],
  ["register totals", "totals=register", "validation_failed"],
  ["an invalid date", "startDate=2026-02-30", "invalid_search"],
])("the export refuses %s before sending a byte", async (_name, query, code) => {
  const { app, sqlite } = makeApp();
  try {
    const response = await app.request(`/api/v1/transactions/export.csv?${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
  } finally { sqlite.close(); }
});
