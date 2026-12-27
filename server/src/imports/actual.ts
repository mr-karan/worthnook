import { join } from "node:path";
import { z } from "zod";

import { stableId } from "../canonical_ids.ts";
import { DomainError } from "../errors.ts";
import { NAME_MAX_CHARS, TEXT_MAX_CHARS } from "../limits.ts";
import { EARLIEST_TRANSACTION_DATE, isValidYmd } from "../time.ts";
import type { Entry, Issue, Known } from "./write.ts";

const flag = z.union([z.literal(0), z.literal(1)]).transform(Boolean);
const id = z.string().min(1);
const name = z.string().nullable().transform(value => value?.trim() ?? "");
const cents = z.int();
const rows = z.object({
  budgetType: z.string().nullable(), currency: z.string().nullable(),
  accounts: z.array(z.object({ id, name, offBudget: flag, closed: flag })),
  groups: z.array(z.object({ id, name, isIncome: flag, hidden: flag })),
  categories: z.array(z.object({ id, name, groupId: id.nullable(), hidden: flag })),
  merged: z.array(z.object({ id, target: id })),
  entries: z.array(z.object({ id, isParent: flag, parentId: id.nullable(), accountId: id, categoryId: id.nullable(), amount: cents,
    date: z.int(), notes: z.string().nullable(), isOpening: flag, otherId: id.nullable(), cleared: flag, payee: name, payeeAccountId: id.nullable() })),
  assigned: z.array(z.object({ month: z.int(), categoryId: id, amount: cents, carries: flag })),
  held: z.array(z.object({ month: z.string(), amount: cents })),
  schedules: z.int(), rules: z.int(),
});
export type ActualRows = z.output<typeof rows>;

const problems: Record<string, ConstructorParameters<typeof DomainError>> = {
  not_actual: ["This is not an export from Actual. In Actual, open Settings and choose Export data. If this is a spreadsheet, save it as a CSV.", 422, "not_actual"],
  too_large: ["This budget is too large to import.", 413, "budget_too_large"],
  too_many_entries: ["This budget has more than 25,000 entries, the most one import can hold.", 413, "budget_too_large"],
  unknown_version: ["This export comes from a version of Actual that can't be read. Update Actual and export again.", 422, "unknown_version"],
  damaged: ["The file is damaged. Export it from Actual again.", 422, "damaged"],
};
const seconds = 20;
const memoryKB = 512 * 1024;
const mostBytes = 24 * 1024 * 1024;

/**
 * Opens the file in a process of its own, which gets the file and nothing else. It is stopped if it takes too long or says too much.
 * The shell sets the system's limits on processor time and memory first. They hold even if this server goes away in the meantime.
 */
async function read(file: Uint8Array, limit: number): Promise<ActualRows> {
  const child = Bun.spawn(["/bin/sh", "-c", `ulimit -t ${limit + 1}; ulimit -d ${memoryKB}; exec "$0" "$@"`,
    process.execPath, join(import.meta.dirname, "actual_reader.ts")], {
    cwd: import.meta.dirname, env: {}, stdin: file, stdout: "pipe", stderr: "ignore",
    timeout: limit * 1000, killSignal: "SIGKILL", maxBuffer: mostBytes,
  });
  const text = await new Response(child.stdout).text();
  await child.exited;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new DomainError(...problems[child.signalCode || child.exitCode ? "too_large" : "damaged"]!);
  }
  const error = (value as { error?: string }).error;
  const parsed = rows.safeParse(value);
  if (error || !parsed.success) throw new DomainError(...problems[error ?? "damaged"]!);
  return parsed.data;
}

let last: Promise<unknown> = Promise.resolve();
/** One reader at a time, since each may use a lot of memory and goes on when its request is given up. The time limit starts with the reader. */
export function readActual(file: Uint8Array, limit = seconds) {
  const turn = last.then(() => read(file, limit));
  last = turn.catch(() => {});
  return turn;
}

/** Actual keeps hundredths, except for the three currencies it knows to have none. */
const fileDigits = (currency: string | null) => currency && ["IRR", "JPY", "KRW"].includes(currency) ? 0 : 2;
const limit = 25_000;

/** Names are how a person and the choices tell things apart, so two of the same get the group or a number added. */
function unique<T extends { name: string }>(items: T[], longer: (item: T) => string = item => item.name) {
  const counts = new Map<string, number>(), taken = new Set<string>();
  for (const { name } of items) counts.set(name, (counts.get(name) ?? 0) + 1);
  return items.map(item => {
    const base = (counts.get(item.name)! > 1 ? longer(item) : item.name) || "No name";
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
    if (name.length > NAME_MAX_CHARS) {
      throw new DomainError(`Names can have at most ${NAME_MAX_CHARS} characters. Shorten "${name.slice(0, 40)}…" in Actual and export again.`, 422, "name_too_long");
    }
    taken.add(name);
    return { ...item, name };
  });
}

const ymd = (day: number) => String(day).replace(/^(\d{4})(\d\d)/, "$1-$2-");

/** Turns Actual's rows into entries, and says what the file knows and a CSV would not: transfers, groups, opening balances and the plan. */
export function actualSource(file: ActualRows, { currency, digits, latest, leaveOut, skip }: { currency: string; digits: number; latest: string; leaveOut: number[]; skip: Set<string> }) {
  if (file.currency && file.currency !== currency) throw new DomainError(`This budget is in ${file.currency}. Only ${currency} can be imported.`, 422, "currency_mismatch");
  const scale = 10 ** (digits - fileDigits(file.currency));
  const money = (amount: number) => {
    const value = scale >= 1 ? amount * scale : amount / Math.round(1 / scale);
    if (!Number.isSafeInteger(value)) throw new DomainError(`An amount in this file needs more than ${digits} decimal places.`, 422, "amount_out_of_range");
    return value || 0;
  };
  const accounts = unique(file.accounts), onBudget = new Map(accounts.filter(a => !a.offBudget).map(a => [a.id, a]));
  const accountNames = new Map(accounts.map(a => [a.id, a.name]));
  const groups = new Map(file.groups.map((g, sortOrder) => [g.id, { id: stableId("import:actual:group:" + g.id),
    name: (g.name || "No name").slice(0, NAME_MAX_CHARS), isIncome: g.isIncome, isHidden: g.hidden, sortOrder }]));
  const categories = new Map(unique(file.categories.filter(c => groups.has(c.groupId!)), c => `${groups.get(c.groupId!)!.name}: ${c.name}`)
    .map((c, sortOrder) => [c.id, { id: stableId("import:actual:category:" + c.id), name: c.name, sortOrder,
      hidden: c.hidden || groups.get(c.groupId!)!.isHidden, group: groups.get(c.groupId!)! }]));
  const merged = new Map(file.merged.map(m => [m.id, m.target]));
  const categoryOf = (id: string | null) => id === null ? undefined : categories.get(merged.get(id) ?? id);

  // Actual counts a split's total in the account and its parts in the budget. What the parts leave over stays an entry of its own.
  const parts = new Map<string, number>();
  for (const e of file.entries) if (e.parentId !== null) parts.set(e.parentId, (parts.get(e.parentId) ?? 0) + e.amount);
  const live = file.entries.map((e, i) => ({ ...e, row: i + 1, amount: e.isParent ? e.amount - (parts.get(e.id) ?? 0) : e.amount }))
    .filter(e => onBudget.has(e.accountId) && !(e.isParent && !e.amount));
  const byId = new Map(live.map(e => [e.id, e]));
  const opening = new Map<string, number>();
  const refused: Issue[] = [], skipped: Issue[] = [], entries: Entry[] = [], unclear: Entry[] = [];
  const all: Known["all"] = [], pairs: [number, number][] = [], left = new Set(leaveOut);
  const usual = live.filter(e => !e.isOpening);
  if (usual.length > limit) throw new DomainError(...problems.too_many_entries!);
  // Opening balances belong to the account here, so a category that only holds those stays behind.
  const used = new Set(usual.map(e => categoryOf(e.categoryId)));
  const onlyOpening = new Set(live.filter(e => e.isOpening).map(e => categoryOf(e.categoryId)).filter(c => !used.has(c)));
  for (const e of live) {
    if (e.isOpening) {
      opening.set(e.accountId, (opening.get(e.accountId) ?? 0) + money(e.amount));
      continue;
    }
    const other = e.otherId === null ? undefined : byId.get(e.otherId);
    const account = onBudget.get(e.accountId)!.name;
    const pair = other && e.amount && !other.isOpening;
    const same = pair && other.amount === -e.amount && other.otherId === e.id && other.accountId !== e.accountId;
    // Worthnook gives both sides of a transfer one date, the day the money left. A side that comes in alone keeps its own.
    const shared = ymd(same && e.amount > 0 ? other.date : e.date);
    const date = other && (left.has(other.row) || skip.has(onBudget.get(other.accountId)!.name)) ? ymd(e.date) : shared;
    const payeeName = (e.payeeAccountId === null ? e.payee : accountNames.get(e.payeeAccountId) ?? e.payee) || (other && onBudget.get(other.accountId)!.name) || null;
    // Actual gives what a split leaves over no category, whatever its row still says.
    const category = (!pair && !e.isParent && categoryOf(e.categoryId)?.name) || null, amountCents = money(e.amount);
    all.push({ row: e.row, account, date: shared, amountCents, category });
    if (same && e.amount < 0) pairs.push([e.row, other.row]);
    if (left.has(e.row)) {
      skipped.push({ row: e.row, reason: "Left out by you." });
      continue;
    }
    try {
      if (!isValidYmd(date) || date < EARLIEST_TRANSACTION_DATE || date > latest) throw new Error(`Use a date between ${EARLIEST_TRANSACTION_DATE} and ${latest}.`);
      if (payeeName && payeeName.length > NAME_MAX_CHARS) throw new Error(`Names can have at most ${NAME_MAX_CHARS} characters.`);
      if (e.notes && e.notes.length > TEXT_MAX_CHARS) throw new Error(`Notes can have at most ${TEXT_MAX_CHARS} characters.`);
      const entry: Entry = { sourceId: "actual:" + e.id, row: e.row, account, date, amountCents, cleared: e.cleared, payeeName, notes: e.notes || null,
        category, transferAccount: null };
      entries.push(entry);
      if (pair && !same) unclear.push(entry);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      refused.push({ row: e.row, code: "bad_row", reason: error.message, text: [account, date, payeeName?.slice(0, 60)].filter(Boolean).join(", ") });
    }
  }
  if (!live.length) refused.push({ row: 1, code: "no_rows", reason: "This budget has no entries." });
  const assigned = file.assigned.flatMap(({ month, categoryId, amount, carries }) => {
    // Merging a category moves its entries. Actual leaves its plan amounts behind, so they don't count there either.
    const category = categories.get(categoryId), key = `${String(month).slice(0, 4)}-${String(month).slice(4)}`;
    if (!category || category.group.isIncome) return [];
    if (!isValidYmd(key + "-01") || key + "-01" < EARLIEST_TRANSACTION_DATE) throw new DomainError(...problems.damaged!);
    return [{ month: key, category: category.name, cents: money(amount), carries }];
  });
  const known: Known = {
    accounts: new Map([...onBudget.values()].map((a, sortOrder) => [a.name, { id: stableId("import:actual:account:" + a.id), archived: a.closed, openingBalanceCents: opening.get(a.id) ?? 0, sortOrder }])),
    categories: new Map([...categories.values()].filter(c => !c.group.isIncome || !onlyOpening.has(c)).map(c => [c.name, c])),
    pairs, unclear, all,
    plan: file.budgetType === null || file.budgetType === "envelope"
      ? { assigned, held: new Map(file.held.map(h => [h.month, money(h.amount)])) } : null,
  };
  return { entries, refused, skipped, total: usual.length, known,
    offBudget: accounts.filter(a => a.offBudget).map(a => ({ name: a.name, count: file.entries.filter(e => e.accountId === a.id && !e.isParent).length })),
    schedules: file.schedules, rules: file.rules };
}
