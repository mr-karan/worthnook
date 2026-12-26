import { writeFileSync } from "node:fs";

import { sql } from "drizzle-orm";
import { expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { operations } from "./operation.ts";
import { send, testApp } from "../test_support.ts";

const TABLES = ["settings", "accounts", "category_groups", "categories", "category_targets", "budgets", "transactions", "recurrences", "payee_categories", "bootstrap_receipts"];
const dump = (db: Db) => JSON.stringify(TABLES.map(table => db.all<object>(sql.raw(`SELECT * FROM ${table}`)).map(row => JSON.stringify(row)).sort()));
const count = (db: Db) => db.all<{ n: number }>(sql`SELECT count(*) AS n FROM changes`)[0]!.n;

/** Repeatable random choices, so a failing seed can be replayed. */
function random(seed: number) {
  const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  return { int, pick: <T>(items: T[]) => items[int(0, items.length - 1)]!, maybe: (p: number) => next() < p };
}

type Step = { tool: string; args: Record<string, unknown>; as?: string };

async function randomStep(app: ReturnType<typeof testApp>["app"], db: Db, tools: string[], r: ReturnType<typeof random>): Promise<Step> {
  const ids = (table: string, where = "1") => db.all<{ id: string }>(sql.raw(`SELECT id FROM ${table} WHERE ${where} ORDER BY rowid`)).map(row => row.id);
  const some = (list: string[]) => list.length ? r.pick(list) : "missing";
  const account = () => some(ids("accounts")), category = () => some(ids("categories")), group = () => some(ids("category_groups"));
  const transaction = () => some(ids("transactions")), bill = () => some(ids("recurrences"));
  const month = () => r.pick(["2026-11", "2026-12", "2027-01"]), day = () => `${month()}-${String(r.int(1, 28)).padStart(2, "0")}`;
  const cents = () => r.int(1, 900_00), name = () => r.pick(["Swiggy", "Rent", "Amazon", "Salary", "Fuel"]) + r.int(1, 4), id = () => crypto.randomUUID();
  const months = () => ({ ...(r.maybe(0.4) && { startMonth: r.pick(["2026-11", "2026-12"]) }), ...(r.maybe(0.4) && { endMonth: r.pick(["2026-12", "2027-01"]) }) });
  const target = () => ({ ...months(), ...r.pick<object>([
    { kind: "monthly", behavior: "refill", amountCents: cents(), dueDay: null },
    { kind: "weekly", behavior: "set_aside", amountCents: cents(), weekday: 1 },
    { kind: "by_date", amountCents: cents(), dueDate: "2027-06-30", repeatMonths: null },
  ]) });
  const make: Record<string, () => Record<string, unknown>> = {
    update_settings: () => ({ body: { salaryDay: r.int(1, 28) } }),
    create_account: () => ({ body: { name: name(), kind: r.pick(["checking", "credit_card", "cash"]), openingBalanceCents: cents() } }),
    update_account: () => ({ id: account(), body: { name: name(), ...(r.maybe(0.3) && { kind: r.pick(["checking", "credit_card"]) }) } }),
    delete_account: () => ({ id: account() }),
    reconcile_account: () => ({ id: account(), body: { revision: "0".repeat(64), statementBalanceCents: 0, transactionIds: [] } }),
    create_category_group: () => ({ body: { name: name(), isIncome: r.maybe(0.2) } }),
    update_category_group: () => ({ id: group(), body: { name: name() } }),
    delete_category_group: () => ({ id: group() }),
    create_category: () => ({ body: { groupId: group(), name: name() } }),
    update_category: () => ({ id: category(), body: { name: name(), hidden: r.maybe(0.5) } }),
    delete_category: () => ({ id: category() }),
    create_transaction: () => ({ body: { accountId: account(), date: day(), amountCents: r.maybe(0.2) ? cents() * 9 : -cents(), payeeName: name(),
      ...(r.maybe(0.25) ? { transferAccountId: account() } : { categoryId: category() }) } }),
    update_transaction: () => ({ id: transaction(), body: r.pick<object>([{ amountCents: -cents() }, { categoryId: category() }, { date: day() }, { notes: name() }]) }),
    bulk_update_transactions: () => ({ body: { transactionIds: [...new Set([transaction(), transaction(), transaction()])], patch: { categoryId: category() } } }),
    delete_transaction: () => ({ id: transaction() }),
    convert_to_transfer: () => ({ id: transaction(), body: { counterpartAccountId: account() } }),
    assign_budget: () => ({ body: { month: month(), categoryId: category(), assignedCents: cents() } }),
    move_budget: () => ({ body: { month: month(), fromCategoryId: r.maybe(0.3) ? null : category(), toCategoryId: category(), amountCents: cents() } }),
    set_target: () => ({ categoryId: category(), body: { month: month(), target: target() } }),
    set_targets: () => ({ body: { month: month(), targets: [...new Set([category(), category()])].map(categoryId => ({ categoryId, target: target() })) } }),
    clear_target: () => ({ categoryId: category(), month: month(), ...months() }),
    auto_assign: () => ({ body: { month: month(), strategy: r.pick(["underfunded", "reset_assigned"]) } }),
    apply_plan: () => ({ body: { month: month(), scenario: { kind: "payday" }, revision: "0".repeat(64) } }),
    create_bill: () => ({ body: { name: name(), accountId: account(), categoryId: category(), amountCents: -cents(), cadence: r.pick(["weekly", "monthly"]), nextDueDate: day() } }),
    update_bill: () => ({ id: bill(), body: { amountCents: -cents() } }),
    delete_bill: () => ({ id: bill() }),
    mark_bill_paid: () => ({ id: bill(), body: { id: id(), dueDate: db.all<{ d: string }>(sql`SELECT next_due_date AS d FROM recurrences ORDER BY rowid LIMIT 1`)[0]?.d ?? day() } }),
    bootstrap_ledger: () => ({ body: { id: id(), accounts: [{ key: "a", name: name(), kind: "checking", openingBalanceCents: cents() }], categoryGroups: [], categories: [], assignments: [], bills: [] } }),
  };
  const tool = r.pick(tools);
  if (!make[tool]) throw new Error("No random arguments for " + tool);
  const args = make[tool]() as { id: string; body: Record<string, unknown> };
  // These two only save against the ledger the caller has just read.
  if (tool === "reconcile_account") {
    const { body } = await send(app, "GET", `/api/v1/accounts/${args.id}/reconcile`);
    const row = body.entries?.[0];
    if (row) Object.assign(args.body, { revision: body.revision, transactionIds: [row.id], statementBalanceCents: body.clearedBalanceCents + (row.cleared ? -1 : 1) * row.amountCents });
  }
  if (tool === "apply_plan") args.body.revision = (await send(app, "POST", "/api/v1/budget/preview", { month: args.body.month, scenario: args.body.scenario })).body.revision;
  return { tool, args };
}

const RUNS = Number(process.env.FUZZ_RUNS ?? 4), STEPS = Number(process.env.FUZZ_STEPS ?? 60);
test("any ledger write can be previewed without a trace, and undone exactly", async () => {
  let tools: string[] = [];
  const saved = new Map<string, number>(), refused = new Map<string, number>();
  for (let seed = 1; seed <= RUNS; seed++) {
    const { app, db } = testApp();
    const r = random(seed);
    tools = operations(app).filter(op => op.method !== "GET" && !/\/(ai|auth|tokens|changes)\b|\/budget\/(preview|compare)$/.test(op.path)).map(op => op.name);
    for (const kind of ["checking", "credit_card", "savings"]) await send(app, "POST", "/api/v1/accounts", { name: kind, kind, openingBalanceCents: 5000_00 });
    for (const name of ["Needs", "Wants"]) {
      const { body } = await send(app, "POST", "/api/v1/category-groups", { name });
      for (const n of [1, 2, 3]) await send(app, "POST", "/api/v1/categories", { name: name + n, groupId: body.group.id });
    }
    // How far one step moves Ready to Assign this month. A preview answers without saving.
    const effect = async (tool: string, body: object) => {
      const { status, body: { before, after, error } } = await send(app, "POST", "/api/v1/changes/preview", { steps: [{ tool, args: { body } }] });
      expect(status, `seed ${seed} ${tool} ${JSON.stringify(body)} ${error}`).toBe(200);
      return after.readyToAssign - before.readyToAssign;
    };
    const start = dump(db), undo: number[] = [];
    for (let i = 0; i < STEPS; i++) {
      const steps: Step[] = [];
      for (let n = r.int(1, 3); n > 0; n--) steps.push(await randomStep(app, db, tools, r));
      const label = `seed ${seed} step ${i} ${JSON.stringify(steps)}`;
      const before = dump(db), entries = count(db);
      const preview = await send(app, "POST", "/api/v1/changes/preview", { steps });
      expect(dump(db), "preview saved: " + label).toBe(before);
      const made = await send(app, "POST", "/api/v1/changes", { requestId: crypto.randomUUID(), steps });
      expect(made.status, label + JSON.stringify([preview.body, made.body])).toBe(preview.status);
      expect(made.status, label + JSON.stringify(made.body)).toBeLessThan(500);
      for (const { tool } of steps) (made.status === 200 ? saved : refused).set(tool, ((made.status === 200 ? saved : refused).get(tool) ?? 0) + 1);
      if (made.status !== 200) {
        expect(dump(db), "a refused change saved something: " + label).toBe(before);
        expect(count(db)).toBe(entries);
        continue;
      }
      expect(made.body.after, label).toEqual(preview.body.after);
      expect(made.body.rowCounts, label).toEqual(preview.body.rowCounts);
      if (made.body.id === null) { expect(dump(db), "an unrecorded write: " + label).toBe(before); continue; }
      const after = dump(db);
      const undone = await send(app, "POST", "/api/v1/changes/undo", { id: made.body.id });
      expect(undone.status, label + JSON.stringify(undone.body)).toBe(200);
      expect(dump(db), "undo differs: " + label).toBe(before);
      const redone = await send(app, "POST", "/api/v1/changes/undo", { id: undone.body.id });
      expect(redone.status, label + JSON.stringify(redone.body)).toBe(200);
      expect(dump(db), "redo differs: " + label).toBe(after);
      undo.push(redone.body.id);

      const today = householdToday(db), month = monthContaining(today, salaryDay(db)), amount = r.int(1, 2000_00);
      const envelopes = db.all<{ id: string; assigned: number }>(sql`SELECT c.id, coalesce(b.assigned_cents, 0) AS assigned FROM categories c
        JOIN category_groups g ON g.id = c.group_id AND NOT g.is_income AND g.name <> 'Credit card payments' LEFT JOIN budgets b ON b.category_id = c.id AND b.month = ${month}`);
      const held = db.all<{ id: string; card: number }>(sql`SELECT id, kind = 'credit_card' AS card FROM accounts`);
      if (!envelopes.length || !held.length) continue;
      const envelope = r.pick(envelopes), account = r.pick(held), cash = held.filter(a => !a.card), other = r.pick(held);
      const rule = `seed ${seed} step ${i} after ${JSON.stringify(steps)}`;
      expect(await effect("assign_budget", { month, categoryId: envelope.id, assignedCents: envelope.assigned + amount }), "assigning: " + rule).toBe(-amount);
      expect(await effect("create_transaction", { accountId: account.id, categoryId: envelope.id, date: today, amountCents: -amount, payeeName: "Shop" }),
        `spending on ${account.card ? "a card" : "cash"}: ` + rule).toBe(0);
      if (cash.length && other.id !== cash[0]!.id) {
        expect(await effect("create_transaction", { accountId: cash[0]!.id, transferAccountId: other.id, date: today, amountCents: -amount }),
          `paying ${other.card ? "a card" : "cash across"}: ` + rule).toBe(0);
      }
    }
    for (const id of undo.reverse()) expect((await send(app, "POST", "/api/v1/changes/undo", { id: id })).status).toBe(200);
    expect(dump(db), "undoing everything, seed " + seed).toBe(start);
  }
  if (process.env.FUZZ_RUNS) {
    writeFileSync(process.env.FUZZ_OUT!, JSON.stringify({ saved: Object.fromEntries(saved), refused: Object.fromEntries(refused) }));
    expect(tools.filter(tool => !saved.get(tool)), "writes that never saved").toEqual([]);
  }
}, 600_000);

test("no ledger write leaves an old answer looking current", async () => {
  const { app, db } = testApp();
  const r = random(11);
  const make = async (tool: string, args: object) => send(app, "POST", "/api/v1/changes", { requestId: crypto.randomUUID(), steps: [{ tool, args }] });
  for (const kind of ["checking", "credit_card", "savings"]) await make("create_account", { body: { name: kind, kind, openingBalanceCents: 5000_00 } });
  const { body: { group } } = await send(app, "POST", "/api/v1/category-groups", { name: "Needs" });
  for (const name of ["Rent", "Food", "Fuel"]) await make("create_category", { body: { name, groupId: group.id } });
  const query: Record<string, string> = {
    budget_plan: "?month=2026-12", preview_auto_assign: "?month=2026-12", get_month: "?month=2026-12", period_report: "?startDate=2026-11-01&endDate=2026-12-31",
    search_transactions: "?totals=register&limit=200&startDate=2026-01-01&endDate=2027-12-31", list_changes: "?limit=100",
  };
  const table: Record<string, string> = { get_account: "accounts", review_account: "accounts", get_transaction: "transactions" };
  const reads = operations(app).filter(op => op.method === "GET" && !/^\/api\/v1\/(auth|tokens|health|events)\b/.test(op.path));
  const seen = new Map<string, { etag: string; body: unknown }>();
  /** Asks again with the last tag. A 304 is right only when a full answer still matches the last one. */
  const compare = async (after: string) => {
    for (const op of reads) {
      const id = table[op.name] && db.all<{ id: string }>(sql.raw(`SELECT id FROM ${table[op.name]} LIMIT 1`))[0]?.id;
      if (op.param && !id) continue;
      const url = op.path.replace(/:\w+/, id || "") + (query[op.name] ?? "");
      const last = seen.get(url);
      const read = (tag?: string) => send(app, "GET", url, undefined, tag ? { "if-none-match": tag } : {});
      const res = await read(last?.etag);
      if (last && res.status === 304) expect((await read()).body, `${op.name} after ${after}`).toEqual(last.body);
      else {
        const etag = res.headers.get("etag")!;
        expect([res.status, (await read(etag)).status], `${op.name} after ${after}`).toEqual([200, 304]);
        seen.set(url, { etag, body: res.body });
      }
    }
  };
  await compare("setup");
  for (const { name: tool, method, path } of operations(app)) {
    if (method === "GET" || /\/(ai|auth|tokens|changes)\b|\/budget\/(preview|compare)$/.test(path)) continue;
    // The generator also makes writes the server refuses.
    let made = { status: 0, body: {} as { id?: number | null } };
    for (let i = 0; i < 200 && !(made.status === 200 && made.body.id); i++) {
      if (tool.startsWith("delete_") || i % 5 === 4) await make("create_transaction", (await randomStep(app, db, ["create_transaction"], r)).args);
      if (tool === "delete_category_group" || tool.endsWith("bill")) await make(tool.endsWith("bill") ? "create_bill" : "create_category_group", (await randomStep(app, db, [tool.endsWith("bill") ? "create_bill" : "create_category_group"], r)).args);
      if (tool === "clear_target") await make("set_target", (await randomStep(app, db, ["set_target"], r)).args);
      made = await make(tool, (await randomStep(app, db, [tool], r)).args);
    }
    expect(made.body.id, tool + " never saved").toBeTruthy();
    await compare(tool);
    if (tool.startsWith("delete_")) {
      await send(app, "POST", "/api/v1/changes/undo", { id: made.body.id });
      await compare("undoing " + tool);
    }
  }
  await send(app, "POST", "/api/v1/changes/preview", { steps: [await randomStep(app, db, ["create_account"], r)] });
  await compare("a preview, which rolls back");
}, 60_000);

test("undo restores a row saved before a column existed, and refuses once the row has moved on", async () => {
  const { app, db } = testApp();
  const post = async (path: string, body: unknown, method = "POST") => (await send(app, method, "/api/v1/" + path, body)).body;
  const { group } = await post("category-groups", { name: "Needs" });
  const { category } = await post("categories", { name: "Rent", groupId: group.id });
  const start = dump(db);
  await send(app, "DELETE", "/api/v1/categories/" + category.id);
  const [{ id }] = (await send(app, "GET", "/api/v1/changes?limit=1")).body.changes;
  db.run(sql`UPDATE changes SET rows = json_remove(rows, '$[0].before.hidden') WHERE id = ${id}`);
  const undone = await post("changes/undo", { id });
  expect(dump(db)).toBe(start);

  await post("categories/" + category.id, { name: "Home" }, "PATCH");
  const refused = await send(app, "POST", "/api/v1/changes/undo", { id: undone.id });
  expect(refused).toMatchObject({ status: 409, body: { code: "change_superseded", row: { table: "categories", name: "Rent" } } });
  expect((await send(app, "GET", "/api/v1/categories")).body.categories).toMatchObject([{ name: "Home" }]);
});

test("undo reaches a target saved before targets had months", async () => {
  const { app, db } = testApp();
  const { body: { group } } = await send(app, "POST", "/api/v1/category-groups", { name: "Needs" });
  const { body: { category } } = await send(app, "POST", "/api/v1/categories", { name: "Travel", groupId: group.id });
  const target = { kind: "monthly", behavior: "set_aside", amountCents: 20_000_00, dueDay: null };
  await send(app, "PUT", "/api/v1/budget/targets/" + category.id, { month: "2026-12", target });
  const start = dump(db);
  await send(app, "PUT", "/api/v1/budget/targets/" + category.id, { month: "2026-12", target: { ...target, amountCents: 1 } });
  const [{ id }] = (await send(app, "GET", "/api/v1/changes?limit=1")).body.changes;
  // 0.5.0 had no end month, and saved no start as null.
  db.run(sql`UPDATE changes SET rows = json_remove(json_set(rows, '$[0].before.startMonth', NULL, '$[0].after.startMonth', NULL), '$[0].before.endMonth', '$[0].after.endMonth') WHERE id = ${id}`);
  expect((await send(app, "POST", "/api/v1/changes/undo", { id })).status).toBe(200);
  expect(dump(db)).toBe(start);
});
