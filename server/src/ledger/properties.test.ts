import { sql } from "drizzle-orm";
import { afterEach, expect, test, vi } from "vitest";

import type { Db } from "../db/index.ts";
import { operations } from "../routes/operation.ts";
import { send, testApp } from "../test_support.ts";

// Random writes through the public API. After each one the figures are recomputed here from the stored rows,
// by the rules in AGENTS.md and without the server's own helpers, and compared with what the server reports.

type App = ReturnType<typeof testApp>["app"];
type Step = { tool: string; args: { id?: string; body?: any; [key: string]: unknown } };
interface Row { id: string; account: string; kind: string; category: string | null; payee: string | null; cents: number; date: string; group: string | null; other: string | null; otherKind: string | null; income: number | null; investing: number | null; cleared: number; tags: string[] }

const TODAY = "2026-12-15", MONTHS = ["2026-11", "2026-12", "2027-01"];
const TABLES = ["settings", "accounts", "category_groups", "categories", "category_targets", "budgets", "transactions", "recurrences", "payee_categories", "bootstrap_receipts", "saved_reports"];
const dump = (db: Db) => JSON.stringify(TABLES.map(table => db.all<object>(sql.raw(`SELECT * FROM ${table}`)).map(row => JSON.stringify(row)).sort()));
const changeCount = (db: Db) => db.all<{ n: number }>(sql`SELECT count(*) AS n FROM changes`)[0]!.n;
const sum = <T>(items: T[], of: (item: T) => number) => items.reduce((total, item) => total + of(item), 0);
const moneyIn = (rows: Array<{ cents: number }>) => sum(rows, row => row.cents), moneyOut = (rows: Array<{ cents: number }>) => 0 - moneyIn(rows);

/** Repeatable random choices, so a failing seed can be replayed. */
function random(seed: number) {
  const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  return { int, pick: <T>(items: T[]) => items[int(0, items.length - 1)]!, maybe: (p: number) => next() < p };
}

async function randomStep(app: App, db: Db, tools: string[], r: ReturnType<typeof random>): Promise<Step> {
  const ids = (table: string) => db.all<{ id: string }>(sql.raw(`SELECT id FROM ${table} ORDER BY rowid`)).map(row => row.id);
  const some = (list: string[]) => list.length ? r.pick(list) : "missing";
  const account = () => some(ids("accounts")), category = () => some(ids("categories")), group = () => some(ids("category_groups"));
  const transaction = () => some(ids("transactions")), bill = () => some(ids("recurrences")), report = () => some(ids("saved_reports"));
  const month = () => r.pick(MONTHS), startDay = db.all<{ day: number }>(sql`SELECT salary_day AS day FROM settings`)[0]!.day;
  // Half the dates are the first or last day of a household month, where a window is easiest to get wrong.
  const day = () => {
    const [year, number] = month().split("-").map(Number) as [number, number];
    return new Date(Date.UTC(year, number - 1, r.pick([r.int(1, 30), r.int(1, 30), startDay, startDay - 1]))).toISOString().slice(0, 10);
  };
  const cents = () => r.int(1, 900_00), name = () => r.pick(["Swiggy", "Rent", "Amazon", "Salary", "Fuel"]) + r.int(1, 4);
  const months = () => ({ ...(r.maybe(0.4) && { startMonth: r.pick(["2026-11", "2026-12"]) }), ...(r.maybe(0.4) && { endMonth: r.pick(["2026-12", "2027-01"]) }) });
  const dueDates = new Map(db.all<{ id: string; due: string }>(sql`SELECT id, next_due_date AS due FROM recurrences`).map(row => [row.id, row.due]));
  const target = () => ({ ...months(), ...r.pick<object>([
    { kind: "monthly", behavior: "refill", amountCents: cents(), dueDay: null },
    { kind: "weekly", behavior: "set_aside", amountCents: cents(), weekday: 1 },
    { kind: "by_date", amountCents: cents(), dueDate: "2027-06-30", repeatMonths: null },
  ]) });
  // The same few tags in any case, so a write often names one the ledger spells differently.
  const tag = () => { const word = r.pick(["Goa", "Home", "Work"]); return r.pick([word, word.toUpperCase(), word.toLowerCase()]); };
  const tags = () => [tag(), tag()].slice(0, r.int(0, 2));
  const place = () => r.maybe(0.2) ? null : { lat: r.int(1290, 1300) / 100, lng: r.int(7755, 7765) / 100 };
  const reportFilters = () => ({
    ...(r.maybe(0.2) && { tag: [tag()] }), ...(r.maybe(0.1) && { excludeTag: [tag()] }),
    ...(r.maybe(0.6) && { categoryId: [...new Set([category(), category()])] }), ...(r.maybe(0.3) && { excludeCategoryId: [category()] }),
    ...(r.maybe(0.3) && { accountId: [account()] }), ...(r.maybe(0.2) && { filterPayee: [name()] }), ...(r.maybe(0.3) && { startDate: day() }),
  });
  const make: Record<string, () => object> = {
    create_saved_report: () => ({ body: { name: name() + r.int(1, 9), filters: reportFilters() } }),
    update_saved_report: () => ({ id: report(), body: r.maybe(0.5) ? { name: name() } : { filters: reportFilters() } }),
    delete_saved_report: () => ({ id: report() }),
    rename_tag: () => ({ body: { tag: tag(), name: tag() } }),
    delete_tag: () => ({ tag: some(db.all<{ tag: string }>(sql`SELECT DISTINCT value AS tag FROM transactions, json_each(transactions.tags) ORDER BY 1`).map(row => row.tag)) }),
    update_settings: () => ({ body: { salaryDay: r.int(1, 28) } }),
    create_account: () => ({ body: { name: name(), kind: r.pick(["checking", "credit_card", "cash"]), openingBalanceCents: cents() } }),
    update_account: () => ({ id: account(), body: { name: name(), archived: r.maybe(0.3), ...(r.maybe(0.3) && { kind: r.pick(["checking", "credit_card"]) }) } }),
    delete_account: () => ({ id: account() }),
    reconcile_account: () => ({ id: account(), body: { revision: "0".repeat(64), statementBalanceCents: 0, transactionIds: [] } }),
    create_category_group: () => ({ body: { name: name(), ...r.pick([{}, { isIncome: true }, { isInvesting: true }]) } }),
    update_category_group: () => ({ id: group(), body: { name: name() } }),
    delete_category_group: () => ({ id: group() }),
    create_category: () => ({ body: { groupId: group(), name: name() } }),
    update_category: () => ({ id: category(), body: { name: name(), hidden: r.maybe(0.5), ...(r.maybe(0.3) && { groupId: group() }) } }),
    move_category: () => ({ id: category(), body: { beforeId: r.maybe(0.3) ? null : category() } }),
    move_category_group: () => ({ id: group(), body: { beforeId: r.maybe(0.3) ? null : group() } }),
    delete_category: () => ({ id: category() }),
    create_transaction: () => ({ body: { accountId: account(), date: day(), amountCents: r.maybe(0.3) ? cents() * 2 : -cents(), payeeName: name(), cleared: r.maybe(0.7), ...(r.maybe(0.5) && { tags: tags() }), ...(r.maybe(0.3) && { location: place() }),
      ...(r.maybe(0.3) ? { transferAccountId: account() } : { categoryId: r.maybe(0.15) ? null : category() }) } }),
    update_transaction: () => ({ id: transaction(), body: r.pick<object>([{ amountCents: -cents() }, { amountCents: cents() }, { categoryId: category() }, { date: day() }, { notes: name() }, { accountId: account() }, { tags: tags() }, { location: place() }]) }),
    bulk_update_transactions: () => ({ body: { transactionIds: [...new Set([transaction(), transaction(), transaction()])], patch: r.pick<object>([{ categoryId: category() }, { accountId: account() }, { addTags: [tag()], removeTags: [tag()] }]) } }),
    bulk_delete_transactions: () => ({ body: { transactionIds: [...new Set([transaction(), transaction()])], ...(r.maybe(0.5) && { changeReconciled: true }) } }),
    tag_matching_transactions: () => ({ body: { filters: { startDate: "2026-01-01", endDate: "2027-12-31", ...reportFilters() }, count: 1, addTags: [tag()], ...(r.maybe(0.5) && { removeTags: [tag()] }) } }),
    delete_transaction: () => ({ id: transaction(), ...(r.maybe(0.5) && { changeReconciled: "true" }) }),
    convert_to_transfer: () => ({ id: transaction(), body: { counterpartAccountId: account() } }),
    assign_budget: () => ({ body: { month: month(), categoryId: category(), assignedCents: cents() } }),
    move_budget: () => ({ body: { month: month(), fromCategoryId: r.maybe(0.3) ? null : category(), toCategoryId: category(), amountCents: cents() } }),
    set_target: () => ({ categoryId: category(), body: { month: month(), target: target() } }),
    set_targets: () => ({ body: { month: month(), targets: [...new Set([category(), category()])].map(categoryId => ({ categoryId, target: target() })) } }),
    clear_target: () => ({ categoryId: category(), month: month(), ...months() }),
    auto_assign: () => ({ body: { month: month(), strategy: r.pick(["underfunded", "reset_assigned"]) } }),
    apply_plan: () => ({ body: { month: month(), scenario: { kind: "payday" }, revision: "0".repeat(64) } }),
    create_bill: () => ({ body: { name: name(), accountId: account(), categoryId: category(), amountCents: -cents(), cadence: r.pick(["once", "weekly", "biweekly", "monthly"]), nextDueDate: day(), ...(r.maybe(0.2) && { endDate: day() }) } }),
    update_bill: () => ({ id: bill(), body: { amountCents: -cents() } }),
    delete_bill: () => ({ id: bill() }),
    mark_bill_paid: () => { const id = bill(); return { id, body: { id: crypto.randomUUID(), dueDate: dueDates.get(id) ?? day() } }; },
    skip_bill: () => { const id = bill(); return { id, body: { dueDate: dueDates.get(id) ?? day() } }; },
    bootstrap_ledger: () => ({ body: { id: crypto.randomUUID(), accounts: [{ key: "a", name: name(), kind: "checking", openingBalanceCents: cents() }], categoryGroups: [], categories: [], assignments: [], bills: [] } }),
  };
  const tool = r.pick(tools);
  if (!make[tool]) throw new Error("No random arguments for " + tool);
  const args = make[tool]() as Step["args"];
  // These only save against the ledger the caller has just read.
  if (tool === "reconcile_account") {
    const { body } = await send(app, "GET", `/api/v1/accounts/${args.id}/reconcile`);
    const row = body.entries?.[0];
    const adjustmentCents = r.maybe(0.3) ? cents() : 0;
    if (row) Object.assign(args.body, { revision: body.revision, transactionIds: [row.id], adjustmentCents, statementBalanceCents: adjustmentCents + body.clearedBalanceCents + (row.cleared ? -1 : 1) * row.amountCents });
  }
  if (tool === "tag_matching_transactions") {
    const query = new URLSearchParams({ totals: "register", limit: "1" });
    for (const [key, value] of Object.entries(args.body.filters)) for (const one of [value].flat()) query.append(key, String(one));
    args.body.count = (await send(app, "GET", "/api/v1/transactions/search?" + query)).body.totals.entryCount;
  }
  if (tool === "apply_plan") args.body.revision = (await send(app, "POST", "/api/v1/budget/preview", { month: args.body.month, scenario: args.body.scenario })).body.revision;
  return { tool, args };
}

const storedRows = (db: Db) => db.all<Omit<Row, "tags"> & { tags: string }>(sql`SELECT t.id, t.account_id AS account, a.kind, t.category_id AS category, t.payee_name AS payee, t.amount_cents AS cents, t.date,
  t.transfer_group_id AS "group", t.transfer_account_id AS other, o.kind AS otherKind, g.is_income AS income, g.is_investing AS investing, t.cleared, t.tags
  FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN accounts o ON o.id = t.transfer_account_id
  LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN category_groups g ON g.id = c.group_id`).map((row): Row => ({ ...row, tags: JSON.parse(row.tags) }));

/** What the household owns after these steps: a purchase lowers it, a transfer cannot. Null when a step may link two stored rows. */
function expectedWorth(db: Db, steps: Step[]): number | null {
  const openings = new Map(db.all<{ id: string; cents: number }>(sql`SELECT id, opening_balance_cents AS cents FROM accounts`).map(a => [a.id, a.cents]));
  const rows = new Map(storedRows(db).filter(row => !row.group).map(row => [row.id, { account: row.account, cents: row.cents }]));
  const bills = new Map(db.all<{ id: string; account: string; cents: number }>(sql`SELECT id, account_id AS account, amount_cents AS cents FROM recurrences`).map(b => [b.id, b]));
  let extra = 0;
  for (const { tool, args: { id = "", body } } of steps) {
    const row = rows.get(id), bill = bills.get(id);
    if (tool === "convert_to_transfer") return null;
    if (tool === "reconcile_account") extra += body.adjustmentCents ?? 0;
    if (tool === "create_account") extra += body.openingBalanceCents;
    if (tool === "bootstrap_ledger") extra += body.accounts[0].openingBalanceCents;
    if (tool === "create_transaction" && !body.transferAccountId) rows.set(crypto.randomUUID(), { account: body.accountId, cents: body.amountCents });
    if (tool === "update_transaction" && row) rows.set(id, { account: body.accountId ?? row.account, cents: body.amountCents ?? row.cents });
    if (tool === "delete_transaction") rows.delete(id);
    if (tool === "bulk_delete_transactions") for (const one of body.transactionIds) rows.delete(one);
    if (tool === "bulk_update_transactions" && body.patch.accountId) {
      for (const one of body.transactionIds) if (rows.has(one)) rows.set(one, { ...rows.get(one)!, account: body.patch.accountId });
    }
    if (tool === "update_bill" && bill) bill.cents = body.amountCents;
    if (tool === "mark_bill_paid" && bill) rows.set(body.id, { ...bill });
    if (tool === "delete_account") {
      openings.delete(id);
      for (const [key, value] of rows) if (value.account === id) rows.delete(key);
    }
  }
  return extra + sum([...openings.values()], cents => cents) + moneyIn([...rows.values()]);
}

/** The household month a date falls in, for a month that starts on `startDay`. */
function monthOf(date: string, startDay: number) {
  if (Number(date.slice(8)) >= startDay) return date.slice(0, 7);
  const [year, month] = date.split("-").map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

function flows(rows: Row[]) {
  const ordinary = rows.filter(row => !row.group);
  const spent = ordinary.filter(row => !row.income && !row.investing && (row.category !== null || row.cents < 0));
  return {
    grossCents: moneyOut(spent.filter(row => row.cents < 0)),
    refundsCents: moneyIn(spent.filter(row => row.cents > 0)),
    spendingCents: moneyOut(spent),
    incomeCents: moneyIn(ordinary.filter(row => row.income || (row.category === null && row.cents > 0))),
    investingCents: moneyOut(ordinary.filter(row => row.investing)),
  };
}

async function checkAccounts(app: App, rows: Row[], worth: number | null) {
  const { accounts } = (await send(app, "GET", "/api/v1/accounts")).body;
  for (const account of accounts) {
    const own = rows.filter(row => row.account === account.id);
    const now = own.filter(row => row.date <= TODAY);
    expect([account.balanceCents, account.clearedBalanceCents, account.upcomingBalanceCents], "balances of " + account.name).toEqual(
      [moneyIn(now), moneyIn(now.filter(row => row.cleared)), moneyIn(own)].map(cents => account.openingBalanceCents + cents));
  }
  if (worth !== null) expect(sum(accounts, (account: any) => account.upcomingBalanceCents), "money created or lost").toBe(worth);
  for (const group of new Set(rows.map(row => row.group).filter(Boolean))) {
    const [a, b, ...more] = rows.filter(row => row.group === group);
    expect([more, a!.cents + b!.cents, a!.date === b!.date, a!.other, b!.other, a!.category, b!.category], "transfer legs").toEqual([[], 0, true, b!.account, a!.account, null, null]);
  }
}

async function checkBudget(app: App, db: Db, rows: Row[], startDay: number) {
  const budgets = db.all<{ category: string; month: string; cents: number }>(sql`SELECT category_id AS category, month, assigned_cents AS cents FROM budgets`);
  const openings = db.all<{ cents: number }>(sql`SELECT opening_balance_cents AS cents FROM accounts WHERE kind <> 'credit_card'`);
  const earliest = budgets.map(row => row.month).sort()[0] ?? "9999-12";
  const current = monthOf(TODAY, startDay);
  let carried = new Map<string, number>();
  for (const month of [...MONTHS, "2027-02"]) {
    const plan = (await send(app, "GET", "/api/v1/budget/plan?month=" + month)).body;
    const inMonth = rows.filter(row => monthOf(row.date, startDay) === month), ordinary = inMonth.filter(row => !row.group);
    const envelopes = plan.groups.flatMap((group: any) => group.categories);
    const next = new Map<string, number>();
    let cardOverspent = 0, setAside = 0;
    for (const row of envelopes) {
      const assigned = moneyIn(budgets.filter(budget => budget.category === row.categoryId && budget.month === month));
      expect(row.assignedCents, `${month} assigned`).toBe(assigned);
      expect(row.availableCents, `${month} Available = carried + assigned + activity`).toBe((carried.get(row.categoryId) ?? 0) + assigned + row.activityCents);
      if (month >= earliest) next.set(row.categoryId, Math.max(0, row.availableCents));
      if (row.isCreditCardPayment) { setAside += row.activityCents; continue; }
      const own = ordinary.filter(entry => entry.category === row.categoryId), out = own.filter(entry => entry.cents < 0);
      expect(row.activityCents, `${month} activity`).toBe(moneyIn(own));
      const over = Math.max(0, -row.availableCents), cash = moneyOut(out.filter(entry => entry.kind !== "credit_card"));
      const card = Math.min(Math.max(0, over - cash), moneyOut(out) - cash);
      expect([row.cashOverspentCents, row.creditOverspentCents], `${month} overspending counts cash first`).toEqual([over - card, card]);
      cardOverspent += card;
    }
    // Funded card spending is set aside for the bill, and paying the bill from cash uses it.
    const charged = moneyOut(ordinary.filter(row => row.kind === "credit_card" && row.category !== null));
    const paid = moneyIn(inMonth.filter(row => row.kind === "credit_card" && row.cents > 0 && row.group && row.otherKind !== "credit_card"));
    expect(setAside, `${month} card payment envelopes`).toBe(charged - cardOverspent - paid);
    const cash = moneyIn(openings) + moneyIn(rows.filter(row => row.kind !== "credit_card" && monthOf(row.date, startDay) <= month));
    const later = month < current ? 0 : moneyIn(budgets.filter(row => row.month > month));
    expect(plan.readyToAssign + sum(envelopes, (row: any) => row.availableCents) + cardOverspent + later, `${month} Ready to Assign plus Available is the cash held`).toBe(cash);
    for (const key of ["assignedCents", "activityCents", "spendingCents", "monthLeftCents", "availableCents"]) {
      expect([sum(envelopes, (row: any) => row[key]), sum(plan.groups, (group: any) => group.totals[key])], `${month} ${key} parts`).toEqual([plan.totals[key], plan.totals[key]]);
    }
    carried = next;
  }
}

async function checkReports(app: App, rows: Row[], startDay: number, metric: "grossCents" | "refundsCents" | "spendingCents" | "incomeCents" | "investingCents") {
  const get = async (path: string) => {
    const { status, body } = await send(app, "GET", "/api/v1/" + path);
    expect(status, path + JSON.stringify(body)).toBe(200);
    return body;
  };
  const range = `startMonth=${MONTHS[0]}&endMonth=${MONTHS[2]}`;
  const of = (month: string) => rows.filter(row => monthOf(row.date, startDay) === month);
  const months = MONTHS.map(month => flows(of(month))), inRange = MONTHS.flatMap(of), all = flows(inRange);

  const breakdown = await get("reports/breakdown?" + range);
  expect(breakdown, "breakdown").toMatchObject({ grossCents: all.grossCents, refundsCents: all.refundsCents, spendingCents: all.spendingCents });
  const { startDate, endDate } = breakdown;
  const period = await get(`reports/period?startDate=${startDate}&endDate=${endDate}`);
  expect(period, "period report").toMatchObject({ ...all, netCents: all.incomeCents - all.spendingCents });
  for (const day of period.days) expect(day.spendingCents, "spending on " + day.date).toBe(flows(inRange.filter(row => row.date === day.date)).spendingCents);
  for (const { categoryId, spendingCents } of period.categories) {
    expect(spendingCents, "category spending").toBe(flows(inRange.filter(row => row.category === categoryId)).spendingCents);
  }
  const trends = await get("reports/trends?" + range);
  for (const [name, parts] of Object.entries({ "breakdown categories": breakdown.categories, "breakdown groups": breakdown.groups, "trend categories": trends.categories,
    "trend groups": trends.groups, "trend months": trends.months, "period days": period.days, "period categories": period.categories, "period payees": period.payees })) {
    expect(sum(parts as any[], part => part.spendingCents), name + " add up").toBe(all.spendingCents);
  }
  trends.months.forEach((month: any, i: number) => expect([month.spendingCents, sum(month.categories, (row: any) => row.spendingCents), month.changeFromAverageCents], "trend " + month.month)
    .toEqual([months[i]!.spendingCents, months[i]!.spendingCents, months[i]!.spendingCents - trends.averageCents]));

  const statement = await get("reports/income-expense?" + range);
  const cells = (pick: (month: typeof months[number]) => number) => ({ cells: months.map(pick), totalCents: sum(months, pick) });
  expect(statement, "income and expense").toMatchObject({ income: { totals: cells(m => m.incomeCents) }, expenses: { totals: cells(m => m.spendingCents) },
    investing: cells(m => m.investingCents), netIncome: cells(m => m.incomeCents - m.spendingCents) });
  expect([sum(statement.income.rows, (row: any) => row.totalCents), sum(statement.expenses.groups, (row: any) => row.totalCents)], "statement rows").toEqual([all.incomeCents, all.spendingCents]);

  const history = await get(`reports/history?months=3&endMonth=${MONTHS[2]}`);
  history.forEach((month: any, i: number) => { const { grossCents: _, ...rest } = months[i]!; expect(month, "history " + month.month).toMatchObject(rest); });

  const overview = await get("overview");
  const upToDate = flows(rows.filter(row => row.date >= overview.period.startDate && row.date <= overview.period.endDate));
  expect(overview.period.startDate <= TODAY && monthOf(overview.period.startDate, startDay)).toBe(monthOf(TODAY, startDay));
  expect(overview.flows, "overview").toMatchObject(upToDate);
  expect(sum(overview.categories, (row: any) => row.cents) + overview.otherCategoryCents, "overview categories").toBe(upToDate.spendingCents);

  const window = `startDate=${startDate}&endDate=${endDate}`;
  const accounts = (await get(`transactions/search?totals=accounts&${window}`)).totals;
  for (const account of accounts) expect(account.spentCents, "account spending").toBe(flows(inRange.filter(row => row.account === account.accountId)).spendingCents);
  const { totals } = await get(`transactions/search?totals=register&${window}`);
  expect([totals.netCents, totals.entryCount, sum(totals.monthNets, (row: any) => row.netCents)], "register").toEqual([moneyIn(inRange), inRange.length, moneyIn(inRange)]);
  expect((await get(`transactions/search?totals=register&metric=${metric.slice(0, -5)}&${window}`)).totals.metricCents, metric).toBe(all[metric]);

  const { totals: spending } = await get("transactions/search?totals=spending"), spent = flows(rows);
  expect([spending.spendingCents, spending.refundsCents], "spending totals").toEqual([spent.spendingCents, spent.refundsCents]);
  for (const name of ["categories", "payees", "periods"]) {
    expect([sum(spending[name], (part: any) => part.spendingCents), sum(spending[name], (part: any) => part.count)], "spending " + name).toEqual([spending.spendingCents, spending.count]);
  }
  for (const { startDate: from, endDate: to, spendingCents } of spending.periods) {
    expect(spendingCents, "spending from " + from).toBe(flows(rows.filter(row => row.date >= from && row.date <= to)).spendingCents);
  }

  const known = { categoryId: (await get("categories")).categories, accountId: (await get("accounts")).accounts };
  const tagged = (row: Row, names: string[]) => row.tags.some(own => names.some(name => name.toLowerCase() === own.toLowerCase()));
  const spellings = [...new Set(rows.flatMap(row => row.tags))];
  expect(new Set(spellings.map(name => name.toLowerCase())).size, "one spelling per tag").toBe(spellings.length);
  expect((await get("tags")).tags, "tag counts").toEqual(spellings.sort((a, b) => a.localeCompare(b, "en")).map(name => ({ name, count: rows.filter(row => row.tags.includes(name)).length })));
  const missing = (list: { id: string }[], ids: string[] = []) => ids.filter(id => !list.some(row => row.id === id)).length;
  for (const report of (await get("reports/saved")).reports) {
    const { categoryId, excludeCategoryId, accountId, filterPayee, tag, excludeTag, startDate: from } = report.filters;
    const gone = missing(known.categoryId, categoryId) + missing(known.categoryId, excludeCategoryId) + missing(known.accountId, accountId)
      + (filterPayee ?? []).filter((payee: string) => !rows.some(row => row.payee === payee)).length
      + [...tag ?? [], ...excludeTag ?? []].filter((name: string) => !rows.some(row => tagged(row, [name]))).length;
    expect(report.gone, "gone filters").toHaveLength(gone);
    const matching = rows.filter(row => (!categoryId || categoryId.includes(row.category)) && !excludeCategoryId?.includes(row.category)
      && (!accountId || accountId.includes(row.account)) && (!filterPayee || filterPayee.includes(row.payee)) && (!from || row.date >= from)
      && (!tag || tagged(row, tag)) && (!excludeTag || !tagged(row, excludeTag)));
    expect(report.spendingCents, "saved report " + JSON.stringify(report.filters)).toBe(gone ? null : flows(matching).spendingCents);
    expect((await get("reports/saved/" + report.id)).totals?.spendingCents ?? null, "a report and the list").toBe(report.spendingCents);
  }

  const seen: string[] = [];
  for (let cursor: string | null = ""; cursor !== null;) {
    const page = await get(`transactions/search?limit=9${cursor && "&cursor=" + cursor}`) as { transactions: Array<{ id: string }>; nextCursor: string | null };
    seen.push(...page.transactions.map(row => row.id));
    cursor = page.nextCursor;
  }
  expect(seen.sort(), "pages list each row once").toEqual(rows.map(row => row.id).sort());
}

afterEach(() => { vi.useRealTimers(); });

const SEEDS = Array.from({ length: Number(process.env.FUZZ_RUNS ?? 12) }, (_, i) => i + 1);
const STEPS = Number(process.env.FUZZ_STEPS ?? 40);
// Weighted so a run holds enough rows for its figures to mean something.
const COMMON = ["create_transaction", "create_transaction", "create_transaction", "create_transaction", "create_transaction", "create_transaction",
  "update_transaction", "update_transaction", "update_transaction", "assign_budget", "assign_budget", "assign_budget", "move_budget", "create_saved_report", "update_saved_report"];

test("after any ledger write the money adds up, a preview leaves no trace, a refusal saves nothing and undo is exact", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  let tools: string[] = [];
  const saved = new Set<string>();
  for (const seed of SEEDS) {
    vi.setSystemTime(new Date(TODAY + "T06:00:00Z"));
    const { app, db } = testApp();
    const r = random(seed), history: string[] = [];
    try {
      tools = operations(app).filter(op => op.method !== "GET" && !/\/(ai|auth|tokens|changes|expenses|receipts)\b|\/budget\/(preview|compare)$/.test(op.path)).map(op => op.name);
      for (const kind of ["checking", "credit_card", "savings", "credit_card"]) await send(app, "POST", "/api/v1/accounts", { name: kind, kind, openingBalanceCents: 5000_00 });
      for (const group of [{ name: "Needs" }, { name: "Wants" }, { name: "Pay", isIncome: true }, { name: "Funds", isInvesting: true }, { name: "Spare" }]) {
        const { body } = await send(app, "POST", "/api/v1/category-groups", group);
        for (const n of group.name === "Spare" ? [] : [1, 2]) await send(app, "POST", "/api/v1/categories", { name: group.name + n, groupId: body.group.id });
      }
      const start = dump(db), undo: number[] = [];
      for (let i = 0; i < STEPS; i++) {
        vi.advanceTimersByTime(60_000);
        const steps: Step[] = [];
        for (let n = r.int(1, 3); n > 0; n--) steps.push(await randomStep(app, db, [...tools, ...COMMON], r));
        history.push(JSON.stringify(steps));
        const before = dump(db), entries = changeCount(db), worth = expectedWorth(db, steps);
        const preview = await send(app, "POST", "/api/v1/changes/preview", { steps });
        expect(dump(db), "a preview saved something").toBe(before);
        const made = await send(app, "POST", "/api/v1/changes", { requestId: crypto.randomUUID(), steps });
        expect(made.status, JSON.stringify([preview.body, made.body])).toBe(preview.status);
        expect(made.status, JSON.stringify(made.body)).toBeLessThan(500);
        if (made.status !== 200) {
          expect([dump(db), changeCount(db)], "a refused change saved something").toEqual([before, entries]);
          continue;
        }
        for (const { tool } of steps) saved.add(tool);
        expect(made.body, "a preview promised something else").toMatchObject({ after: preview.body.after, rowCounts: preview.body.rowCounts });
        if (made.body.id === null) { expect(dump(db), "an unrecorded write").toBe(before); continue; }
        const after = dump(db);
        expect(after, "recorded a change that changed nothing").not.toBe(before);
        vi.advanceTimersByTime(60_000);
        const undone = await send(app, "POST", "/api/v1/changes/undo", { id: made.body.id });
        expect([undone.status, dump(db)], "undo" + JSON.stringify(undone.body)).toEqual([200, before]);
        const redone = await send(app, "POST", "/api/v1/changes/undo", { id: undone.body.id });
        expect([redone.status, dump(db)], "redo" + JSON.stringify(redone.body)).toEqual([200, after]);
        undo.push(redone.body.id);

        const rows = storedRows(db), startDay = (await send(app, "GET", "/api/v1/settings")).body.salaryDay;
        await checkAccounts(app, rows, worth);
        await checkBudget(app, db, rows, startDay);
        await checkReports(app, rows, startDay, r.pick(["grossCents", "refundsCents", "spendingCents", "incomeCents", "investingCents"]));
      }
      for (const id of undo.reverse()) expect((await send(app, "POST", "/api/v1/changes/undo", { id })).status).toBe(200);
      expect(dump(db), "undoing everything").toBe(start);
    } catch (error) {
      (error as Error).message = `seed ${seed}, change ${history.length}: ${(error as Error).message}\nThe changes so far:\n${history.join("\n")}`;
      throw error;
    }
  }
  expect(tools.filter(tool => !saved.has(tool)), "writes that never saved").toEqual([]);
}, 600_000);

test("no ledger write leaves an old answer looking current", async () => {
  const { app, db } = testApp();
  const r = random(11);
  const make = async (tool: string, args: object) => send(app, "POST", "/api/v1/changes", { requestId: crypto.randomUUID(), steps: [{ tool, args }] });
  for (const kind of ["checking", "credit_card", "savings"]) await make("create_account", { body: { name: kind, kind, openingBalanceCents: 5000_00 } });
  const { body: { group } } = await send(app, "POST", "/api/v1/category-groups", { name: "Needs" });
  for (const name of ["Rent", "Food", "Fuel"]) await make("create_category", { body: { name, groupId: group.id } });
  const query: Record<string, string> = {
    budget_plan: "?month=2026-12", preview_auto_assign: "?month=2026-12", get_month: "?month=2026-12", period_report: "?startDate=2026-11-01&endDate=2026-12-31", spending_places: "?startDate=2026-11-01&endDate=2026-12-31",
    search_transactions: "?totals=register&limit=200&startDate=2026-01-01&endDate=2027-12-31", list_changes: "?limit=100", payee_category: "?payee=Swiggy1",
  };
  const table: Record<string, string> = { get_account: "accounts", review_account: "accounts WHERE archived = 0", get_transaction: "transactions", preview_delete_transaction: "transactions", read_saved_report: "saved_reports" };
  const reads = operations(app).filter(op => op.method === "GET" && !/^\/api\/v1\/(auth|tokens|app|health|events|expenses)\b/.test(op.path));
  const seen = new Map<string, { etag: string; body: unknown }>();
  /** Asks again with the last tag. A 304 is right only when a full answer still matches the last one. */
  const compare = async (after: string) => {
    for (const op of reads) {
      const id = table[op.name] && db.all<{ id: string }>(sql.raw(`SELECT id FROM ${table[op.name]} ORDER BY rowid LIMIT 1`))[0]?.id;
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
    if (method === "GET" || /\/(ai|auth|tokens|changes|expenses|receipts)\b|\/budget\/(preview|compare)$/.test(path)) continue;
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
