import { Database } from "bun:sqlite";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { addApp } from "../auth/apps.ts";
import { issueExpenseToken } from "../auth/expense_tokens.ts";
import { createSession } from "../auth/sessions.ts";
import { issueToken } from "../auth/tokens.ts";
import * as backup from "../backup/online_backup.ts";
import { restoreGeneration } from "../backup/restore.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { periodFlows } from "../repos/overview.ts";
import { onLedgerChange } from "../repos/command.ts";
import { send, testApp } from "../test_support.ts";
import { importLedger } from "../imports/test_support.ts";
import { ynabYear } from "../imports/test_ynab.ts";

const base = "/api/v1/auth/import";
const columns = { date: 0, amount: 1, account: 2, payee: 3, category: 4, note: 5 };
const csv = { currency: "INR", columns };
const bank = { name: "Bank", action: "new", kind: "checking", openingBalanceCents: 10000 };
const choices = { csv, accounts: [bank] };
const header = "Date,Amount,Account,Payee,Category,Note\n";
const coffee = "2025-02-01,-3.10,Bank,Cafe,Food,Tea\n";
const file = header + coffee;
function setup(demo = false, currency = "INR") {
  const ledger = importLedger({ demo, currency });
  return { ...ledger, save: (data = file, options: object = choices) => ledger.save(data, options) };
}

test("preview has no persistent effects, import sends one event, text stays text and undo restores every table", async () => {
  const { db, upload, dump, history, entries, undo, scheduled } = setup();
  const before = dump(), events: (string | undefined)[] = [];
  onLedgerChange(db, name => events.push(name));
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
  const data = header + '2025-02-01,-3.10,Bank,=2+2,Food,<b>Tea</b>\n';
  const inspect = await upload(data, { csv: { currency: "INR" } });
  expect(inspect.body).toMatchObject({ fingerprint: null, columns: expect.arrayContaining([{ name: "Payee", samples: ["=2+2"] }]) });
  const { body } = await upload(data, choices);
  expect(body).toMatchObject({ count: 1, samples: [{ amountCents: -310, payeeName: "=2+2", notes: "<b>Tea</b>" }],
    accounts: [{ beforeCents: 0, afterCents: 9690, oldOpeningBalanceCents: 0, openingBalanceCents: 10000 }] });
  expect(dump()).toEqual(before);
  expect(history()).toEqual([]);
  expect(events).toEqual([]);
  expect(network).not.toHaveBeenCalled();
  expect(await backup.readBackupPointer(join(scheduled, "imports"))).toBeNull();
  const result = await upload(data, choices, body.fingerprint);
  expect(result).toMatchObject({ status: 200, body: { count: 1, changeId: 1, backupAt: expect.any(Number) } });
  expect(events).toEqual(["import_csv"]);
  expect(history()).toHaveLength(1);
  expect(entries()).toMatchObject([{ amountCents: -310, payeeName: "=2+2", notes: "<b>Tea</b>", cleared: true }]);
  expect((await undo(1)).status).toBe(200);
  expect(dump()).toEqual(before);
  expect((await upload(data, choices)).body.count).toBe(1);
});

test("a bad last row, changed choices, a new ledger entry or a changed result cannot be saved", async () => {
  const { upload, dump, history, call } = setup();
  const before = dump();
  const { body: { fingerprint } } = await upload(file, choices);
  const invalid = file + "2025-02-29,3,Bank,Cafe,Food,last\n";
  expect((await upload(invalid, choices)).body).toMatchObject({ refused: [{ row: 3 }], fingerprint: null });
  for (const [data, options, stamp] of [[invalid, choices, fingerprint], [file, { ...choices, ordinary: [2] }, fingerprint],
    [file, choices, fingerprint.split(".")[0] + "." + "0".repeat(64)]] as const) {
    expect(await upload(data, options, stamp)).toMatchObject({ status: 409, body: { code: "preview_changed" } });
  }
  expect(dump()).toEqual(before);
  expect(history()).toEqual([]);
  await call("accounts", { name: "Cash" });
  expect((await upload(file, choices, fingerprint)).status).toBe(409);
  expect(history()).toHaveLength(1);
});

test("the revision is checked under the write lock after the backup", async () => {
  const { upload, history, call } = setup();
  const { body: { fingerprint } } = await upload(file, choices);
  const create = backup.createOnlineBackup;
  vi.spyOn(backup, "createOnlineBackup").mockImplementationOnce(async input => {
    const result = await create(input);
    await call("accounts", { name: "Later" });
    return result;
  });
  expect((await upload(file, choices, fingerprint)).status).toBe(409);
  expect(history().map(c => c.operation)).toEqual(["create_account"]);
});

test("a failed backup stops the import even with scheduled backups off", async () => {
  const { upload, scheduled, dump, history } = setup();
  const before = dump();
  const { body: { fingerprint } } = await upload(file, choices);
  writeFileSync(scheduled, "blocked");
  expect(await upload(file, choices, fingerprint)).toMatchObject({ status: 503, body: { code: "backup_failed", error: expect.stringMatching(/backup failed/i) } });
  expect(history()).toEqual([]);
  expect(dump()).toEqual(before);
});

test("keep the newest three import backups apart, without changing the scheduler's pointer or generations, and restore one", async () => {
  const { save, dbPath, dir, scheduled } = setup();
  const root = join(scheduled, "imports");
  for (let i = 0; i < 2; i++) await backup.createOnlineBackup({ outputDir: scheduled, databases: [dbPath] });
  const pointer = await backup.readBackupPointer(scheduled);
  const generations = (folder: string) => readdirSync(join(folder, "generations")).sort();
  const originals = generations(scheduled), saved = [];
  for (let i = 0; i < 5; i++) {
    const name = "Bank" + i;
    const { backupAt } = await save(file.replace("Bank", name), { csv, accounts: [{ ...bank, name }] });
    const current = (await backup.readBackupPointer(root))!;
    expect(Date.parse(current.createdAt)).toBe(backupAt);
    saved.push(current.generation);
  }
  expect(generations(scheduled)).toEqual(originals);
  expect(await backup.readBackupPointer(scheduled)).toEqual(pointer);
  expect(generations(root)).toEqual(saved.slice(-3));
  const to = join(dir, "restored.db");
  await restoreGeneration({ from: join(root, "generations", saved.at(-1)!), to, force: false });
  const restored = new Database(to, { readonly: true });
  try { expect(restored.query("SELECT id FROM transactions").all()).toHaveLength(4); }
  finally { restored.close(); }
});

test("repeat, append, delete by hand, restore and undo an import", async () => {
  const { save, upload, entries, call, undo, history } = setup();
  const { preview } = await save();
  const accountId = preview.accounts[0].id;
  const add = { csv, accounts: [{ name: "Bank", action: "add", accountId, balance: "add" }] };
  const original = entries()[0]!.id;
  expect(await save()).toMatchObject({ changeId: null, count: 0 });
  expect(history()).toHaveLength(1);
  const more = header + coffee + coffee;
  const second = await save(more, add);
  expect(second).toMatchObject({ count: 1, preview: { skipped: [{ row: 2 }], likelyDuplicates: { count: 0 } } });
  expect(entries()).toHaveLength(2);
  expect((await undo(second.changeId)).status).toBe(200);
  expect((await upload(more, add)).body).toMatchObject({ count: 1, deleted: [] });
  expect((await call("transactions/" + original, undefined, "DELETE")).status).toBe(200);
  expect((await upload(file, add)).body).toMatchObject({ count: 0, deleted: [{ row: 2, id: original }] });
  expect((await save(file, { ...add, restoreDeleted: [2] })).count).toBe(1);
  expect(entries()[0]!.id).toBe(original);
});

test("two payments to one shop stay apart when their bank lines are tidied, and the file is recognised later", async () => {
  const { upload, save, entries } = setup();
  const line = (id: string) => `2025-02-01,-3.10,Bank,UPI-SWIGGY-swiggy@icici-ICIC0000001-${id}-UPI,Food,\n`;
  await save(header + line("634512907745"));
  const both = { ...choices, accounts: [{ name: "Bank", action: "add", accountId: entries()[0]!.accountId, balance: "add" }] };
  expect((await upload(header + line("634512907745") + line("634512907746"), both)).body).toMatchObject({ count: 1, alreadyImported: 1 });
  expect(entries()).toMatchObject([{ payeeName: "Swiggy", notes: "UPI-SWIGGY-swiggy@icici-ICIC0000001-634512907745-UPI" }]);
});

test("one typed purchase matches only one of two equal purchases, and the owner can keep it", async () => {
  const { call, upload, save, entries } = setup();
  const { body: { account } } = await call("accounts", { name: "Current", openingBalanceCents: 5000 });
  const typed = await call("transactions", { accountId: account.id, date: "2025-02-01", amountCents: -310 });
  const data = file + coffee;
  const target = { name: "Bank", action: "add", accountId: account.id };
  expect((await upload(data, { csv, accounts: [target] })).body.fingerprint).toBeNull();
  const add = { csv, accounts: [{ ...target, balance: "add" }] };
  expect((await upload(data, add)).body).toMatchObject({ count: 1, likelyDuplicates: { count: 1, totalCents: 310,
    rows: [{ row: 2, matchId: typed.body.transaction.id }] }, accounts: [{ beforeCents: 4690, afterCents: 4380, openingBalanceCents: 5000 }] });
  expect((await save(data, { ...add, keepDuplicates: [2] })).count).toBe(2);
  expect(entries()).toHaveLength(3);
});

test("keep today's balance includes transfers, creates the card envelope and undoes exactly", async () => {
  const { call, dump, entries, save, undo, db, upload } = setup();
  const { body: { account } } = await call("accounts", { name: "Current", openingBalanceCents: 9000 });
  const before = dump();
  const data = header.trim() + ",Other\n2025-02-01,-5,Bank,,,Out,Card\n2025-02-01,5,Card,,,In,Bank\n";
  const mapping = { csv: { ...csv, columns: { ...columns, transferAccount: 6 } }, accounts: [
    { name: "Bank", action: "add", accountId: account.id, balance: "keep" },
    { name: "Card", kind: "credit_card", action: "new", openingBalanceCents: -500, balanceCents: 0 }] };
  const saved = await save(data, mapping);
  expect(saved.preview).toMatchObject({ transfers: 1, accounts: [
    { beforeCents: 9000, afterCents: 9000, oldOpeningBalanceCents: 9000, openingBalanceCents: 9500 }, { afterCents: 0 }] });
  expect(entries().map(e => e.notes)).toEqual(["Out\nIn", "Out\nIn"]);
  expect(entries().map(e => e.origin)).toEqual(["manual", "manual"]);
  expect(entries()[0]!.transferGroupId).toBeTruthy();
  expect(db.select().from(schema.categories).get()!.id).toBe(canonicalCreditCardPaymentCategoryId(saved.preview.accounts[1].id));
  expect((await undo(saved.changeId)).status).toBe(200);
  expect(dump()).toEqual(before);
  const ambiguous = data + data.slice(data.indexOf("\n") + 1);
  expect((await upload(ambiguous, mapping)).body.fingerprint).toBeNull();
  expect((await upload(ambiguous, { ...mapping, pairs: [[2, 3], [4, 5]] })).body).toMatchObject({
    transfers: 2, refused: [{ reason: expect.stringContaining("Card") }], fingerprint: null });
  expect((await upload(data, { ...mapping, pairs: [[2, 3], [2, 3]] })).body.fingerprint).toBeNull();
});

test("classify inflows, skip an account and reject mixed currency, missing choices and unknown fields", async () => {
  const { save, upload, db, entries } = setup();
  const data = file + "2025-02-02,1,Bank,Cafe,Food,\n2025-02-03,4,Bank,Pay,,\n2025-02-04,-1,Cash,,,\n";
  const options = { csv, accounts: [bank, { name: "Cash", action: "skip" }] };
  expect((await upload(data, options)).body).toMatchObject({ refused: [{ row: 3 }, { row: 4 }], skipped: [{ row: 5 }], fingerprint: null });
  expect((await upload(data, { csv })).body.sourceAccounts).toEqual(["Bank", "Cash"]);
  expect((await upload(file, { ...choices, csv: { ...csv, currency: "USD" } })).status).toBe(422);
  expect((await upload(file.replace("Tea", "USD"), { ...choices, csv: { ...csv, columns: { ...columns, note: undefined, currency: 5 } } })).body.fingerprint).toBeNull();
  for (const bad of [{ ...choices, extra: 1 }, { ...choices, csv: { ...csv, extra: 1 } }, { ...choices, accounts: [{ ...bank, extra: 1 }] }]) {
    expect((await upload(data, bad)).status).toBe(400);
  }
  await save(data, { ...options, categories: [{ name: "Food", income: false }], inflows: [{ row: 4, category: "Wages", kind: "income" }] });
  expect(entries()).toHaveLength(3);
  expect(periodFlows(db, "2025-02-01", "2025-02-28").flows).toMatchObject({ spendingCents: 210, refundsCents: 100, incomeCents: 400 });
});

test("newest entry teaches a payee only once, and a later memory survives undo", async () => {
  const { call, db, save, undo, entries } = setup();
  const { body: { account } } = await call("accounts", { name: "Cash" });
  const { body: { group } } = await call("category-groups", { name: "Own" });
  const { body: { category } } = await call("categories", { name: "Own", groupId: group.id });
  const buy = (payeeName: string) => call("transactions", { accountId: account.id, payeeName, categoryId: category.id,
    date: "2025-01-01", amountCents: -25 });
  await buy("Known");
  const { changeId } = await save(file + "2025-01-01,-5,Bank,CAFE,Travel,\n2025-02-02,-5,Bank,Known,Food,\n");
  const memories = () => db.select().from(schema.payeeCategories).all();
  expect(memories()).toMatchObject([{ categoryId: category.id }, { normalizedPayee: "cafe", categoryId: entries()[1]!.categoryId }]);
  await buy("Cafe");
  expect((await undo(changeId)).status).toBe(200);
  expect(memories().map(m => m.categoryId)).toEqual([category.id, category.id]);
});

test("ordinary undo keeps a newer payee memory but refuses an edited entry", async () => {
  const { call, history, undo, db, entries, dump } = setup();
  const { body: { account } } = await call("accounts", { name: "Bank" });
  const { body: { group } } = await call("category-groups", { name: "Own" });
  const add = async (name: string) => {
    const { body: { category } } = await call("categories", { name, groupId: group.id });
    await call("transactions", { accountId: account.id, payeeName: "Shop", categoryId: category.id, date: "2025-01-01", amountCents: -25 });
    return { categoryId: category.id, id: history().at(-1)!.id };
  };
  const first = await add("Food"), second = await add("Coffee");
  expect((await undo(first.id)).status).toBe(200);
  expect(db.select().from(schema.payeeCategories).get()?.categoryId).toBe(second.categoryId);
  const id = entries()[0]!.id;
  await call("transactions/" + id, { notes: "later" }, "PATCH");
  const before = dump();
  expect(await undo(second.id)).toMatchObject({ status: 409, body: { counts: { transactions: 1 }, blockers: [{ id }] } });
  expect(dump()).toEqual(before);
});

test("a later memory pointing at a category being undone goes with it", async () => {
  const { save, db, undo, entries, call } = setup();
  const { changeId } = await save(file + "2025-01-01,-2,Bank,Store,Travel,\n");
  const { body: { account } } = await call("accounts", { name: "Other" });
  const { body: { transaction } } = await call("transactions", { accountId: account.id, payeeName: "Cafe",
    categoryId: entries()[1]!.categoryId, date: "2025-02-02", amountCents: -50 });
  await call("transactions/" + transaction.id, undefined, "DELETE");
  expect((await undo(changeId)).status).toBe(200);
  expect(db.select().from(schema.payeeCategories).all()).toEqual([]);
});

test("later entries, bills, plans, targets and categories block undo with counts and links", async () => {
  const { save, entries, call, db, undo, dump } = setup();
  const { changeId } = await save();
  const { accountId, categoryId } = entries()[0]!;
  const groupId = db.select().from(schema.categories).get()!.groupId;
  const other = (await call("accounts", { name: "Cash" })).body.account.id;
  const buy = { date: "2025-02-02", amountCents: -50 };
  const later = (await call("transactions", { ...buy, accountId })).body.transaction.id;
  await call("transactions", { ...buy, accountId: other, payeeName: "Cafe", categoryId });
  await call("bills", { accountId, name: "Rent", cadence: "monthly", nextDueDate: "2027-01-05", amountCents: -1000 });
  await call("budget/assign", { categoryId, month: "2026-12", assignedCents: 1000 });
  await call("budget/targets/" + categoryId, { month: "2026-12",
    target: { kind: "monthly", behavior: "refill", amountCents: 1000, dueDay: null } }, "PUT");
  await call("categories", { groupId, name: "Later" });
  const before = dump();
  const { body } = await undo(changeId);
  expect(body.counts).toEqual({ transactions: 2, recurrences: 1, categories: 1, budgets: 1, category_targets: 1 });
  expect(body.blockers).toContainEqual(expect.objectContaining({ table: "transactions", id: later }));
  expect(body.blockers).toContainEqual({ table: "budgets", id: categoryId, month: "2026-12" });
  expect(body.error).toMatch(/2 entries.*1 bill/);
  expect(body.error).not.toContain(accountId);
  expect(dump()).toEqual(before);
});

test.each(["edit", "unclear", "rename"])("later %s blocks undo and changes nothing", async action => {
  const { save, call, entries, dump, undo } = setup();
  const { changeId } = await save();
  const { id, accountId } = entries()[0]!;
  if (action === "rename") await call("accounts/" + accountId, { name: "Renamed" }, "PATCH");
  else await call("transactions/" + id, action === "edit" ? { notes: "later" } : { cleared: false }, "PATCH");
  const before = dump();
  expect(await undo(changeId)).toMatchObject({ status: 409, body: { code: "change_superseded",
    blockers: [{ id: action === "rename" ? accountId : id }], error: expect.stringMatching(/1 (account|entry)/) } });
  expect(dump()).toEqual(before);
});

test("the list has only imports that are not undone, and undo works after the entry in its way is put back", async () => {
  const { save, call, entries, undo, dump, list } = setup();
  const empty = dump();
  expect(await list()).toEqual([]);
  const first = await save();
  await call("transactions", { accountId: entries()[0]!.accountId, date: "2025-02-03", amountCents: -100 });
  const later = entries().at(-1)!.id;
  const second = await save(file + "2025-02-04,-2,Bank,Store,Food,\n",
    { csv, accounts: [{ name: "Bank", action: "add", accountId: entries()[0]!.accountId, balance: "add" }] });
  expect(await list()).toEqual([{ id: second.changeId, at: expect.any(Number), operation: "import_csv", count: 1, fileName: "data.csv" }, { id: first.changeId, at: expect.any(Number), operation: "import_csv", count: 1, fileName: "data.csv" }]);

  const { body: { id: undoId } } = await undo(second.changeId);
  expect(await list()).toMatchObject([{ id: first.changeId }]);
  await undo(undoId);
  expect(await list()).toHaveLength(2);
  await undo(second.changeId);

  expect((await undo(first.changeId)).body.blockers).toEqual([{ table: "transactions", id: later, date: "2025-02-03", payeeName: null, amountCents: -100 }]);
  await call("transactions/" + later, undefined, "DELETE");
  const { id, notes } = entries()[0]!;
  await call("transactions/" + id, { notes: "later" }, "PATCH");
  expect((await undo(first.changeId)).body.blockers).toEqual([{ table: "transactions", id, date: "2025-02-01", payeeName: "Cafe", amountCents: -310 }]);
  await call("transactions/" + id, { notes }, "PATCH");
  expect((await undo(first.changeId)).status).toBe(200);
  expect(await list()).toEqual([]);
  expect(dump()).toEqual(empty);
});

test.each(["add", "keep", "new"] as const)("an entry deleted since, or brought back by a later import, never blocks undo for good (%s)", async mode => {
  const { save, call, entries, undo, dump, later, list } = setup();
  if (mode !== "new") await call("accounts", { name: "Bank", openingBalanceCents: 10000 });
  const empty = dump();
  const into = (balance: string) => ({ name: "Bank", action: "add", accountId: accountId(), balance });
  const accountId = () => (dump()[1] as { id: string }[])[0]!.id;
  const two = file + "2025-02-02,-2,Bank,Store,Food,\n";

  const first = await save(two, { csv, accounts: [mode === "new" ? bank : into(mode)] });
  const { id } = entries().find(e => e.payeeName === "Cafe")!;
  await call("transactions/" + id, undefined, "DELETE");
  const shifted = later(empty);
  const second = await save(two, { csv, accounts: [into(mode === "new" ? "add" : mode)], restoreDeleted: [2] });
  expect(entries()).toHaveLength(2);

  // The later import is in the way until it is undone. Then nothing is, though the entry is gone again.
  expect((await undo(first.changeId)).status).toBe(409);
  expect(await list()).toMatchObject([{ id: second.changeId, count: 1 }, { id: first.changeId, count: 2 }]);
  expect((await undo(second.changeId)).status).toBe(200);
  expect((await undo(first.changeId)).status).toBe(200);
  expect(dump()).toEqual(shifted);
  expect(await list()).toEqual([]);
});

test("an import with nothing left is not listed, and one whose account was deleted can still be undone", async () => {
  const { save, call, entries, undo, dump, list } = setup();
  const { body: { account } } = await call("accounts", { name: "Bank", openingBalanceCents: 10000 });
  const { body: { group } } = await call("category-groups", { name: "Own" });
  const { body: { category } } = await call("categories", { name: "Food", groupId: group.id });
  const into = { name: "Bank", action: "add", accountId: account.id, balance: "add" };
  const { changeId } = await save(file, { csv, accounts: [into], categories: [{ name: "Food", categoryId: category.id }] });
  const { id } = entries()[0]!;
  await call("transactions/" + id, undefined, "DELETE");
  expect(await list()).toEqual([]);

  const kept = await save(file.replace("Food", "Travel"), { csv, accounts: [{ ...into, balance: "keep" }] });
  await call("accounts/" + account.id, undefined, "DELETE");
  expect(await list()).toMatchObject([{ id: kept.changeId }]);
  expect((await undo(kept.changeId)).status).toBe(200);
  expect(dump()[3]).toHaveLength(1);
  expect(await list()).toEqual([]);

  await undo(changeId);
  expect((await undo(changeId)).body).toMatchObject({ code: "nothing_to_undo" });
});

test("deleting what any other change added still blocks its undo", async () => {
  const { call, history, undo, entries } = setup();
  const { body: { account } } = await call("accounts", { name: "Bank" });
  await call("transactions", { accountId: account.id, date: "2025-01-01", amountCents: -25 });
  const added = history().at(-1)!.id, { id } = entries()[0]!;
  await call("transactions/" + id, undefined, "DELETE");
  expect(await undo(added)).toMatchObject({ status: 409, body: { code: "change_superseded",
    blockers: [{ table: "transactions", id, deleted: true, date: "2025-01-01", payeeName: null, amountCents: -25 }] } });
});

test("an account imported before and then archived says to bring it back", async () => {
  const { save, call, entries, upload } = setup();
  await save();
  const archive = (body: object) => call("accounts/" + entries()[0]!.accountId, { archived: true, ...body }, "PATCH");
  await archive({ adjustmentCents: (await archive({})).body.adjustmentCents });
  const { body } = await upload(file + "2025-02-04,-2,Bank,Store,Food,\n", choices);
  expect(body.refused).toMatchObject([{ code: "account_exists", reason: "Bank was imported before and is archived. Bring it back, then add to it instead of making a new account." }]);
});

test("only a same-origin owner cookie can send either upload, before reading any of the body", async () => {
  const { app, db, session, owner, call } = setup();
  const tokens = [session, createSession(db, "owner", undefined, "read-only").token,
    issueToken(db, { name: "Agent", scope: "full" }).token, issueToken(db, { name: "Reader", scope: "read-only" }).token,
    issueExpenseToken(db, { name: "Expense", userId: "owner", accountIds: [], maxAmountCents: 500 }).token,
    addApp(db, { name: "App", access: { transactions: "change" } }).token];
  const member = { cookie: "worthnook_session=" + createSession(db, "member").token };
  const demo = setup(true);
  const body = "x".repeat(2 * 1024 * 1024);
  for (const path of [base, base + "/preview"]) {
    for (const headers of [member, { ...owner, origin: "https://other.example" }, ...tokens.map(token => ({ authorization: "Bearer " + token }))]) {
      const req = new Request("http://localhost" + path, { method: "POST", headers, body });
      expect((await app.request(req)).status).toBe(403);
      expect(req.bodyUsed).toBe(false);
    }
    expect((await app.request(path, { method: "POST", body })).status).toBe(401);
    expect((await demo.app.request(path, { method: "POST", headers: demo.owner, body })).status).toBe(403);
    expect((await app.request(path, { method: "POST", headers: owner, body })).status).toBe(400);
    expect((await app.request(path, { method: "POST", headers: owner, body: body.repeat(8) + "x" })).status).toBe(413);
  }
  expect((await send(app, "GET", base, undefined, owner)).status).toBe(200);
  for (const headers of [member, ...tokens.map(token => ({ authorization: "Bearer " + token }))]) {
    expect((await send(app, "GET", base, undefined, headers)).status).toBe(403);
  }
  expect((await send(app, "GET", base)).status).toBe(401);
  expect((await send(demo.app, "GET", base, undefined, demo.owner)).status).toBe(403);
  for (const tool of ["preview_import", "import_csv", "list_imports"]) {
    expect((await call("changes/preview", { steps: [{ tool }] })).body.code).toBe("unknown_step");
  }
});

test("every other route that takes a body refuses 2 MB", async () => {
  const { app, owner } = setup();
  const body = "x".repeat(2 * 1024 * 1024);
  const routes = app.routes.filter(r => !["GET", "HEAD", "ALL"].includes(r.method) && !r.path.startsWith(base));
  expect(routes.length).toBeGreaterThan(50);
  for (const { method, path } of routes) {
    const result = await app.request(path.replace(/:\w+/g, "sample"), { method, headers: owner, body });
    expect(result.status, method + path).toBe(413);
  }
});

test("20,000 entries with a multi-megabyte file preview, save and undo as one change", async () => {
  const { save, entries, undo, dump } = setup();
  const before = dump();
  const data = header + Array.from({ length: 20_000 }, (_, i) => coffee.replace("Tea", "x".repeat(90) + i)).join("");
  const { count, changeId, preview } = await save(data);
  expect(count).toBe(20_000);
  expect(preview.samples).toHaveLength(5);
  expect(preview.accounts[0].afterCents).toBe(10000 - 310 * 20_000);
  expect(entries()).toHaveLength(20_000);
  expect((await undo(changeId)).status).toBe(200);
  expect(dump()).toEqual(before);
}, 30_000);

test("an unmarked possible transfer needs a decision, including for the incoming leg", async () => {
  const { save, upload, entries, undo } = setup();
  const data = file + "2025-02-01,3.10,Cash,Cafe,,Return\n";
  const options = { csv, accounts: [bank, { name: "Cash", kind: "cash", action: "new" }] };
  expect((await upload(data, options)).body).toMatchObject({ fingerprint: null, refused: [{ row: 2 }, { row: 3 }] });
  const pair = await save(data, { ...options, pairs: [[2, 3]] });
  expect(pair.preview.transfers).toBe(1);
  expect(entries().every(e => e.categoryId === null)).toBe(true);
  expect((await undo(pair.changeId)).status).toBe(200);
  await save(data, { ...options, ordinary: [2, 3], inflows: [{ row: 3, category: "Food", kind: "refund" }] });
  const [out, into] = entries();
  expect(out!.categoryId).toBeTruthy();
  expect(into).toMatchObject({ categoryId: out!.categoryId, transferGroupId: null });
});

test("an exact import ID still counts after a person moves the entry to a different account", async () => {
  const { call, save, entries, upload } = setup();
  await save();
  const { body: { account } } = await call("accounts", { name: "Other" });
  expect((await call("transactions/" + entries()[0]!.id, { accountId: account.id }, "PATCH")).status).toBe(200);
  expect((await upload(file, choices)).body).toMatchObject({ count: 0, deleted: [], skipped: [{ row: 2, reason: "Already imported." }] });
});

test("an existing category can be chosen, except a card payment envelope", async () => {
  const { call, upload, save, entries } = setup();
  const { body: { group } } = await call("category-groups", { name: "Expenses" });
  const { body: { category } } = await call("categories", { name: "Meals", groupId: group.id });
  const { body: { account } } = await call("accounts", { name: "Card", kind: "credit_card" });
  const mapping = (categoryId: string) => ({ ...choices, categories: [{ name: "Food", categoryId }] });
  expect((await upload(file, mapping(canonicalCreditCardPaymentCategoryId(account.id)))).body).toMatchObject({ fingerprint: null, refused: [{ row: 2 }] });
  await save(file, mapping(category.id));
  expect(entries()[0]!.categoryId).toBe(category.id);
});

test.each([["JPY", "31", -31], ["KWD", "3.101", -3101]])("read minor units from the %s ledger", async (currency, amount, cents) => {
  const { save, entries, upload } = setup(false, currency);
  const options = { ...choices, csv: { ...csv, currency } };
  expect((await upload(file.replace("3.10", currency === "JPY" ? "31.1" : "3.1011"), options)).body.fingerprint).toBeNull();
  await save(file.replace("3.10", amount), options);
  expect(entries()[0]!.amountCents).toBe(cents);
});

test("a source balance must match down to the last minor unit", async () => {
  const { upload, dump } = setup();
  const before = dump();
  const wrong = await upload(file, { csv, accounts: [{ ...bank, balanceCents: 9691 }] });
  expect(wrong.body).toMatchObject({ fingerprint: null, refused: [{ row: 2, reason: expect.stringContaining("Bank") }] });
  expect(dump()).toEqual(before);
  expect((await upload(file, { csv, accounts: [{ ...bank, balanceCents: 9690 }] })).body.fingerprint).toBeTruthy();
});

test("a row that cannot be read can be left out, and the choice is part of the preview", async () => {
  const { upload, save, entries } = setup();
  const data = file + "Total,-3.10,,,,\n";
  const { body } = await upload(data, choices);
  expect(body).toMatchObject({ fingerprint: null, refused: [{ row: 3 }] });
  const { preview, count } = await save(data, { ...choices, leaveOut: [3] });
  expect(count).toBe(1);
  expect(preview.skipped).toEqual([{ row: 3, reason: "Left out by you." }]);
  expect(entries()).toHaveLength(1);
});

test("a category with only money in is never silently a refund", async () => {
  const { upload, save, db } = setup();
  const data = file + "2025-02-03,400,Bank,Work,Salary,\n";
  expect((await upload(data, choices)).body).toMatchObject({ fingerprint: null, refused: [{ row: 3, reason: expect.stringContaining("Salary") }] });
  await save(data, { ...choices, categories: [{ name: "Salary", income: true }] });
  expect(periodFlows(db, "2025-02-01", "2025-02-28").flows).toMatchObject({ spendingCents: 310, incomeCents: 40000 });
});

test("one entry the other way never decides whether a category is income", async () => {
  const { upload, save, db } = setup();
  const salary = "2025-02-03,400,Bank,Work,Salary,\n2025-02-04,500,Bank,Work,Salary,\n2025-02-05,-12.34,Bank,,Salary,Correction\n";
  const refund = coffee + "2025-02-06,1.10,Bank,Cafe,Food,Refund\n";
  const { body } = await upload(header + salary + refund, choices);
  expect(body.fingerprint).toBeNull();
  expect(body.refused).toMatchObject([2, 3, 6].map(row => ({ row, code: "inflow_category_kind" })));
  expect(body.mixedCategories).toEqual([
    { name: "Salary", inCount: 2, inCents: 90000, outCount: 1, outCents: 1234, income: true },
    { name: "Food", inCount: 1, inCents: 110, outCount: 1, outCents: 310, income: false },
  ]);
  await save(header + salary + refund, { ...choices, categories: [{ name: "Salary", income: true }, { name: "Food", income: false }] });
  expect(periodFlows(db, "2025-02-01", "2025-02-28").flows).toMatchObject({ incomeCents: 88766, spendingCents: 200 });
});

const ynabKinds = [{ name: "Inflow: Ready to Assign", income: true }, { name: "Food: Groceries", income: false }];

test.each([false, true])("a made-up YNAB year asks about Ready to Assign, with a downward adjustment: %s", async adjustment => {
  const { upload, save, db } = setup(false, "USD");
  const year = ynabYear({ adjustment });
  const choices = { csv: year.csv, accounts: year.accounts };
  const { refused, mixedCategories } = (await upload(year.file, choices)).body;
  expect(new Set(refused.map((r: any) => r.code))).toEqual(new Set(["inflow_category_kind"]));
  expect(new Set(refused.map((r: any) => r.entry.category))).toEqual(new Set(ynabKinds.map(c => c.name)));
  expect(mixedCategories.map((c: any) => [c.name, c.income]))
    .toEqual([...adjustment ? [["Inflow: Ready to Assign", true]] : [], ["Food: Groceries", false]]);
  await save(year.file, { ...choices, categories: ynabKinds });
  expect(periodFlows(db, "2025-01-01", "2025-12-31").flows).toMatchObject({ incomeCents: year.readyCents, spendingCents: year.spentCents });
});

test("a made-up YNAB year keeps its transfers, cleared balances and category groups, and undo takes all of it back", async () => {
  const { save, db, dump, undo, entries } = setup(false, "USD");
  const year = ynabYear(), before = dump();
  const { changeId, preview } = await save(year.file, { csv: year.csv, accounts: year.accounts, categories: ynabKinds });
  expect(preview.transfers).toBe(36);
  for (const a of preview.accounts) {
    expect([a.name, a.afterCents, a.clearedBalanceCents]).toEqual([a.name, year.balance(a.name), year.balance(a.name) - year.uncleared(a.name)]);
  }
  const moved = entries().filter(e => e.transferGroupId);
  expect(moved).toHaveLength(72);
  expect(moved.every(e => e.payeeName === null && e.categoryId === null)).toBe(true);
  const groups = new Map(db.select().from(schema.categoryGroups).all().map(g => [g.id, g]));
  const placed = db.select().from(schema.categories).all().map(c => `${groups.get(c.groupId)!.name}: ${c.name}`).toSorted();
  expect(placed).toEqual(["Credit card payments: Visa", "Food: Groceries", "Food: Other", "Housing: Household", "Housing: Rent",
    "Inflow: Ready to Assign", "Personal: Fees", "Personal: Other"]);
  expect([...groups.values()].filter(g => g.isIncome).map(g => g.name)).toEqual(["Inflow"]);
  expect((await undo(changeId)).status).toBe(200);
  expect(dump()).toEqual(before);
});

test("entries imported without their groups are recognised in a file read with them", async () => {
  const { upload, save } = setup(false, "USD");
  const year = ynabYear(), { categoryGroup: _, ...columns } = year.csv.columns;
  const { count, preview } = await save(year.file, { csv: { ...year.csv, columns }, accounts: year.accounts,
    categories: [{ name: "Ready to Assign", income: true }, { name: "Groceries", income: false }] });
  const accounts = preview.accounts.map((a: any) => ({ name: a.name, action: "add", accountId: a.id, balance: "add" }));
  expect((await upload(year.file, { csv: year.csv, accounts })).body).toMatchObject({ alreadyImported: count, count: 0, refused: [] });
});

test("only two uncategorised sides that name each other become a transfer without asking", async () => {
  const { upload, save, db } = setup();
  const accounts = [bank, { name: "Cash", action: "new", kind: "cash" }];
  const move = (cents: string, category = "") => `2025-02-01,-${cents},Bank,Transfer : Cash,${category},\n2025-02-01,${cents},Cash,Transfer : Bank,,\n`;
  const twice = header + move("5") + move("5");
  expect((await upload(twice, { csv, accounts })).body).toMatchObject({ transfers: 2, refused: [] });
  expect((await upload(twice, { csv, accounts, ordinary: [2, 4] })).body).toMatchObject({ transfers: 0, refused: [{ row: 3 }, { row: 5 }] });
  // Money sent to a tracking account has a category in YNAB, because it is spent there.
  expect((await upload(header + move("5", "Investing"), { csv, accounts })).body)
    .toMatchObject({ transfers: 0, refused: [{ row: 2, code: "possible_transfer" }, { row: 3, code: "possible_transfer" }] });
  // One side that names an account the import leaves out is an ordinary entry.
  await save(header + move("5", "Investing"), { csv, accounts: [bank, { name: "Cash", action: "skip" }] });
  expect(periodFlows(db, "2025-02-01", "2025-02-28").flows).toMatchObject({ spendingCents: 500, incomeCents: 0 });
});

test("a group the ledger already has is used, and income stays out of a spending group", async () => {
  const { call, save, db } = setup();
  const { body: { group } } = await call("category-groups", { name: "Everyday" });
  const grouped = { ...csv, columns: { date: 0, amount: 1, account: 2, categoryGroup: 3, category: 4 } };
  const data = "Date,Amount,Account,Group,Category\n2025-02-01,-3,Bank,everyday,Food\n2025-02-02,2,Bank,everyday,Cashback\n2025-02-03,-1,Bank,Credit Card Payments,Fee\n";
  await save(data, { csv: grouped, accounts: [bank], categories: [{ name: "everyday: Cashback", income: true }] });
  const groups = new Map(db.select().from(schema.categoryGroups).all().map(g => [g.id, g.name]));
  expect(db.select().from(schema.categories).all().map(c => [c.name, groups.get(c.groupId)]).toSorted())
    .toEqual([["Cashback", "Imported income"], ["Fee", "Imported expenses"], ["Food", "Everyday"]]);
  expect(groups.get(group.id)).toBe("Everyday");
});

test("no likelier answer when the amounts and the number of entries disagree", async () => {
  const { upload } = setup();
  const { body } = await upload(file + "2025-02-06,900,Bank,Shop,Food,\n2025-02-07,-5,Bank,Cafe,Food,\n", choices);
  expect(body.mixedCategories).toMatchObject([{ name: "Food", inCount: 1, outCount: 2, income: null }]);
});

test("a newer export for an account imported before says to add to it", async () => {
  const { upload, save } = setup();
  await save();
  const { body } = await upload(file + "2025-02-03,-1,Bank,Cafe,Food,\n", choices);
  expect(body).toMatchObject({ fingerprint: null, refused: [{ reason: expect.stringMatching(/Bank was imported before. Add to it/) }] });
});

test("with login turned off nobody can import", async () => {
  const { app } = testApp({ requireAuth: false });
  for (const path of [base, base + "/preview"]) expect((await app.request(path, { method: "POST", body: "x" })).status).toBe(401);
});

test("every refused decision carries a stable code", async () => {
  const { call, upload, save } = setup();
  const { body: { account } } = await call("accounts", { name: "Current" });
  const { body: { account: card } } = await call("accounts", { name: "Card", kind: "credit_card" });

  expect((await upload(file, { csv })).body.refused).toMatchObject([{ row: 2, code: "account_needed" }]);
  expect((await upload(file, { csv, accounts: [{ name: "Bank", action: "add", accountId: account.id }] })).body.refused)
    .toMatchObject([{ row: 2, code: "balance_mode_needed" }]);
  expect((await upload(file, { csv, accounts: [{ ...bank, balanceCents: 9999 }] })).body.refused)
    .toMatchObject([{ row: 2, code: "balance_mismatch" }]);
  expect((await upload(file + "2025-02-03,400,Bank,Employer,,\n", choices)).body.refused)
    .toMatchObject([{ row: 3, code: "inflow_needs_category" }]);
  expect((await upload(file + "2025-02-03,400,Bank,Employer,Salary,\n", choices)).body.refused)
    .toMatchObject([{ row: 3, code: "inflow_category_kind" }]);
  expect((await upload(file, { ...choices, categories: [{ name: "Food", categoryId: canonicalCreditCardPaymentCategoryId(card.id) }] })).body.refused)
    .toMatchObject([{ row: 2, code: "invalid_category" }]);

  const transferFile = file + "2025-02-01,3.10,Cash,Cafe,,Return\n";
  const twoAccounts = { csv, accounts: [bank, { name: "Cash", kind: "cash", action: "new" }] };
  expect((await upload(transferFile, twoAccounts)).body.refused)
    .toMatchObject([{ row: 2, code: "possible_transfer" }, { row: 3, code: "possible_transfer" }]);
  expect((await upload(transferFile, { ...twoAccounts, pairs: [[2, 99]] })).body.refused)
    .toContainEqual(expect.objectContaining({ row: 2, code: "transfer_missing_pair" }));
  expect((await upload(transferFile, { ...twoAccounts, pairs: [[2, 3], [2, 3]] })).body.refused)
    .toContainEqual(expect.objectContaining({ row: 2, code: "invalid_transfer_pair" }));
  const longNotes = header + `2025-02-01,-3.10,Bank,Cafe,,${"a".repeat(1500)}\n2025-02-01,3.10,Cash,Cafe,,${"b".repeat(1500)}\n`;
  expect((await upload(longNotes, { ...twoAccounts, pairs: [[2, 3]] })).body.refused)
    .toContainEqual(expect.objectContaining({ row: 2, code: "transfer_notes_too_long" }));

  await save();
  expect((await upload(file + "2025-02-03,-1,Bank,Cafe,Food,\n", choices)).body.refused)
    .toMatchObject([{ code: "account_exists" }]);
});

test("money in can go to a chosen category even when the file uses its name for another", async () => {
  const { call, upload, save, entries } = setup();
  const { body: { group } } = await call("category-groups", { name: "Own" });
  const [food, other] = await Promise.all(["Food", "Other"].map(async name => (await call("categories", { name, groupId: group.id })).body.category.id));
  const data = file + "2025-02-03,4,Bank,Shop,,\n";
  const mapped = { ...choices, categories: [{ name: "Food", categoryId: other }] };
  const { count, preview } = await save(data, { ...mapped, inflows: [{ row: 3, categoryId: food, kind: "refund" }] });
  expect(count).toBe(2);
  expect(preview).toMatchObject({ moneyInCents: 400, moneyOutCents: 310, alreadyImported: 0 });
  expect(entries().map(e => e.categoryId)).toEqual([other, food]);
  expect((await upload(data, { ...mapped, inflows: [{ row: 3, categoryId: food, kind: "income" }], accounts: [{ ...bank, name: "Bank" }] })).body.alreadyImported).toBe(2);
  for (const bad of [{}, { categoryId: food, category: "Food" }]) {
    expect((await upload(data, { ...mapped, inflows: [{ row: 3, kind: "refund", ...bad }] })).status).toBe(400);
  }
});

test("a skipped account's categories need no choice", async () => {
  const { upload } = setup();
  const { body } = await upload(file + "2025-02-03,-4,Cash,Shop,Fun,\n", { csv, accounts: [bank, { name: "Cash", action: "skip" }] });
  expect(body).toMatchObject({ sourceAccounts: ["Bank", "Cash"], sourceCategories: ["Food"] });
});

test("the balance choice counts entries that still need a decision", async () => {
  const { call, upload } = setup();
  const { body: { account } } = await call("accounts", { name: "Current", openingBalanceCents: 5000 });
  const { body } = await upload(file + "2025-02-03,40,Bank,Pay,,\n", { csv, accounts: [{ name: "Bank", action: "add", accountId: account.id }] });
  expect(body.accounts).toMatchObject([{ beforeCents: 5000, addedCents: 3690 }]);
  expect(body.refused.map((r: { code: string }) => r.code)).toEqual(["inflow_needs_category", "balance_mode_needed"]);
});

test("money in without a category goes into the file's own category, also when that category's entries are duplicates", async () => {
  const { save, upload, call, db } = setup();
  const { id } = (await call("accounts", { name: "Bank", kind: "checking" })).body.account;
  await call("transactions", { accountId: id, date: "2025-02-01", amountCents: -310, payeeName: "Typed by hand" });
  const data = "Date,Amount,Account,Payee,Group,Category\n2025-02-01,-3.10,Bank,Cafe,Food,Dining Out\n2025-02-02,2.00,Bank,Cafe,,\n";
  const options = { csv: { currency: "INR", columns: { date: 0, amount: 1, account: 2, payee: 3, categoryGroup: 4, category: 5 } },
    accounts: [{ name: "Bank", action: "add", accountId: id, balance: "add" }], inflows: [{ row: 3, category: "Food: Dining Out", kind: "refund" }] };
  expect((await upload(data, options)).body.likelyDuplicates.count).toBe(1);
  await save(data, options);
  await save(data, { ...options, keepDuplicates: [2] });
  expect(db.select().from(schema.categories).all().map(c => c.name)).toEqual(["Dining Out"]);
  expect(db.select().from(schema.categoryGroups).all().map(g => g.name)).toEqual(["Food"]);
});

const starting = "Date,Amount,Account,Payee,Category,Note\n2025-02-01,-3.10,Bank,Cafe,Food,\n2025-01-01,3000,Bank,Starting Balance,Ready,\n2025-01-01,-800,Visa,starting balance,,\n2025-02-03,-50,Visa,Grocer,Food,\n";
const startingAccounts = [{ name: "Bank", action: "new", kind: "checking" }, { name: "Visa", action: "new", kind: "credit_card" }];
const fold = { csv, accounts: startingAccounts, startingBalances: true };

test("starting balance rows become opening balances, outside income and spending, and undo restores them", async () => {
  const { save, dump, undo, entries, db, upload } = setup();
  const before = dump();
  const { changeId, count, preview } = await save(starting, fold);
  expect(count).toBe(2);
  expect(preview.sourceCategories).toEqual(["Food"]);
  expect(preview.startingBalances).toMatchObject({ found: 2, kept: [], taken: [{ row: 3, amountCents: 300000 }, { row: 4, amountCents: -80000 }] });
  expect(preview.accounts).toMatchObject([
    { name: "Bank", openingBalanceCents: 300000, afterCents: 299690, addedCents: 299690, startingCents: 300000 },
    { name: "Visa", openingBalanceCents: -80000, afterCents: -85000, addedCents: -85000 }]);
  expect(entries().map(e => e.payeeName)).toEqual(["Cafe", "Grocer"]);
  expect(periodFlows(db, "2025-01-01", "2025-02-28").flows).toMatchObject({ incomeCents: 0, spendingCents: 5310 });

  // The same file again knows the rows, whichever way the choice stands.
  const [bankId, visaId] = preview.accounts.map((a: any) => a.id);
  const again = [{ name: "Bank", action: "add", accountId: bankId, balance: "add" }, { name: "Visa", action: "add", accountId: visaId, balance: "add" }];
  for (const startingBalances of [true, false]) {
    expect((await upload(starting, { ...fold, accounts: again, startingBalances })).body).toMatchObject({ count: 0, alreadyImported: 4, refused: [],
      startingBalances: { found: 0 }, accounts: [{ afterCents: 299690 }, { afterCents: -85000 }] });
  }
  expect((await undo(changeId)).status).toBe(200);
  expect(dump()).toEqual(before);
  expect((await upload(starting, fold)).body).toMatchObject({ count: 2, startingBalances: { found: 2 } });
});

test("without the choice, starting balance rows stay ordinary entries and the choice can come later without doubling them", async () => {
  const { save, upload } = setup();
  const options = { csv, accounts: startingAccounts, categories: [{ name: "Ready", income: true }] };
  const { preview } = await save(starting, options);
  expect(preview).toMatchObject({ count: 4, startingBalances: { found: 2, taken: [] } });
  const again = preview.accounts.map((a: any) => ({ name: a.name, action: "add", accountId: a.id, balance: "add" }));
  expect((await upload(starting, { ...fold, accounts: again })).body).toMatchObject({ count: 0, alreadyImported: 4, startingBalances: { found: 0 } });
});

test("an opening balance that is already there is never replaced, and keeping today's balance works it out again", async () => {
  const { call, dump, save, undo, upload } = setup();
  const { body: { account } } = await call("accounts", { name: "Current", openingBalanceCents: 5000 });
  const only = header + "2025-01-01,3000,Bank,Starting Balance,,\n2025-02-01,-3.10,Bank,Cafe,Food,\n";
  const to = (balance?: string) => ({ csv, startingBalances: true, accounts: [{ name: "Bank", action: "add", accountId: account.id, ...(balance && { balance }) }] });
  expect((await upload(only, to("add"))).body).toMatchObject({ startingBalances: { taken: [], kept: [{ row: 2, reason: "The account already has a starting balance." }] },
    refused: [{ row: 2, code: "inflow_needs_category" }], accounts: [{ openingBalanceCents: 5000 }] });
  expect((await upload(only, { ...fold, accounts: [{ ...startingAccounts[0], openingBalanceCents: 100 }] })).body.startingBalances.taken).toEqual([]);
  const before = dump();
  const { changeId, preview } = await save(only, to("keep"));
  expect(preview.accounts).toMatchObject([{ beforeCents: 5000, afterCents: 5000, oldOpeningBalanceCents: 5000, openingBalanceCents: 5310, addedCents: 299690, startingCents: 300000 }]);
  expect((await upload(only, to("add"))).body).toMatchObject({ alreadyImported: 2, accounts: [{ afterCents: 5000 }] });
  expect((await undo(changeId)).status).toBe(200);
  expect(dump()).toEqual(before);
});

test("an existing account without an opening balance takes the row, and one made by an earlier import asks first", async () => {
  const { call, save, upload } = setup();
  const { body: { account } } = await call("accounts", { name: "Current" });
  const only = header + "2025-01-01,3000,Bank,Starting Balance,,\n";
  const { count, preview } = await save(only, { csv, startingBalances: true, accounts: [{ name: "Bank", action: "add", accountId: account.id, balance: "add" }] });
  expect(count).toBe(0);
  expect(preview.accounts).toMatchObject([{ beforeCents: 0, afterCents: 300000, openingBalanceCents: 300000 }]);
  await save(header + "2025-02-01,-3.10,Visa,Cafe,Food,\n", { csv, accounts: [startingAccounts[1]] });
  expect((await upload(header + "2025-01-01,-800,Visa,Starting Balance,,\n", { ...fold, accounts: [startingAccounts[1]] })).body.refused)
    .toMatchObject([{ code: "account_exists" }]);
});

test.each([
  ["an earlier entry in the file", "2025-01-01,3000,Bank,Starting Balance,,\n2024-12-31,-5,Bank,Cafe,Food,\n", "The account has entries from before that date."],
  ["two such rows", "2025-01-01,3000,Bank,Starting Balance,,\n2025-01-01,20,Bank,Starting Balance,,\n", "The account has more than one of these rows."],
])("%s keeps a starting balance as an ordinary entry and says so", async (_, rows, reason) => {
  const { upload } = setup();
  const { body } = await upload(header + rows, { ...fold, accounts: [startingAccounts[0]] });
  expect(body.startingBalances.taken).toEqual([]);
  expect(body.startingBalances.kept[0]).toMatchObject({ row: 2, account: "Bank", amountCents: 300000, reason });
});

test("money a refund left in a past month stays in its category, unless the ledger already has a plan", async () => {
  const rows = header + "2025-10-04,50,Bank,Shop,Clothes,\n2025-10-05,-20,Bank,Cafe,Food,\n2025-11-02,-1,Bank,Cafe,Food,\n";
  const options = { ...choices, categories: [{ name: "Clothes", income: false }] };
  const available = async ({ call }: Pick<ReturnType<typeof setup>, "call">, month: string) => {
    const { body } = await call("budget/plan?month=" + month, undefined, "GET");
    return { ready: body.readyToAssign, clothes: body.groups.flatMap((g: any) => g.categories).find((c: any) => c.categoryName === "Clothes").availableCents };
  };
  const fresh = setup();
  await fresh.save(rows, options);
  const clothes = fresh.db.select().from(schema.categories).all().find(c => c.name === "Clothes")!;
  await fresh.call("budget/assign", { categoryId: clothes.id, month: "2025-11", assignedCents: 100 });
  expect(await available(fresh, "2025-11")).toEqual({ ready: 10000 + 5000 - 2000 - 100 - 5000, clothes: 5100 });
  // A zero is not an assignment, so a category can still turn out to be income.
  const other = setup();
  await other.save(rows, options);
  expect((await other.call("category-groups/" + clothes.groupId, { isIncome: true }, "PATCH")).status).toBe(200);

  const planned = setup();
  const group = (await planned.call("category-groups", { name: "Home" })).body.group;
  const rent = (await planned.call("categories", { name: "Rent", groupId: group.id })).body.category;
  await planned.call("budget/assign", { categoryId: rent.id, month: "2025-11", assignedCents: 700 });
  await planned.save(rows, options);
  expect(planned.db.select().from(schema.budgets).all()).toEqual([{ categoryId: rent.id, month: "2025-11", assignedCents: 700 }]);
  expect((await available(planned, "2025-11")).clothes).toBe(0);
});
