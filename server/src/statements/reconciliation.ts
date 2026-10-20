import { and, eq, gte, inArray, isNull, lte, ne } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { DomainError } from "../errors.ts";
import { accounts, categories, transactions } from "../db/schema.ts";
import { type DbOrTx, newId, recordCommand } from "../repos/command.ts";
import { compileEnabled, runRulesForWriteTraced } from "../rules/engine.ts";
import { addDays, dayDiff, nowMs } from "../time.ts";
import { matchDedupe, MATCH_WINDOW_DAYS } from "../sms/matching.ts";
import { normalizePayee } from "../ai/payee_normalizer.ts";
import { listUsers } from "../auth/users.ts";
import { pairOwnTransfer } from "../transactions/own_transfers.ts";
import { ordinaryUnlinked } from "../transactions/predicates.ts";
import { insertTransactionRow, updateTransactionRow, writableTransaction } from "../transactions/source_identity.ts";
import { resolveCategory } from "../transactions/category_suggester.ts";
import {
  convertToTransfer,
  unambiguousCounterpart,
  detectCardPayment,
} from "../transactions/card_payments.ts";

export interface ReconcileLineInput {
  lineId: string;
  date: string;
  amountCents: number;
  payee: string | null;
  notes: string | null;
  categoryHint?: string;
  /** A person's own category choice for a new row. It outranks rules; null means none. */
  categoryId?: string | null;
  importedId: string;
  originalAmountCents?: number;
  originalCurrency?: string;
}

type TxnRow = typeof transactions.$inferSelect;
const MAX_SPLIT_CANDIDATES = 200;
const MAX_SPLIT_SEARCH_WORK = 50_000;
const STATEMENT_EXPLICIT_FIELDS = new Set(["accountId"]);
const STATEMENT_EXPLICIT_WITH_CATEGORY = new Set(["accountId", "categoryId"]);

interface SplitSearchBudget {
  remaining: number;
}

interface SplitSearchResult {
  matches: TxnRow[][];
  eligibleTransactionIds: Set<string>;
  tooManyRows: boolean;
  budgetExhausted: boolean;
  truncated: boolean;
}

export type ReconciledLine =
  | {
      line: ReconcileLineInput;
      status: "matched";
      matchType:
        | "exact"
        | "fuzzy-amount"
        | "split"
        | "transfer"
        | "already-imported"
        | "reconciled";
      transactionIds: string[];
      enrichment: {
        payee: boolean;
        notes: boolean;
        /** The row would gain this line's `importedId` as its source identity. */
        originRef: boolean;
        /** The row would gain this line's original price annotation. */
        original: boolean;
        /** The row would clear: the statement line is bank evidence. */
        cleared: boolean;
      };
    }
  | {
      line: ReconcileLineInput;
      status: "ambiguous";
      matchType: "exact" | "fuzzy-amount" | "split" | "transfer" | "reconciled";
      candidateTransactionIds: string[][];
      reason?: string;
    }
  | {
      line: ReconcileLineInput;
      status: "missing";
      proposedTransfer?: {
        transactionId: string;
        accountId: string;
      };
    };

export interface LedgerOnlyLine {
  transactionId: string;
  date: string;
  amountCents: number;
  payee: string | null;
  notes: string | null;
}

export interface StatementReconciliationReport {
  accountId: string;
  lines: ReconciledLine[];
  ledgerOnly: LedgerOnlyLine[];
  counts: {
    matched: number;
    ambiguous: number;
    missing: number;
    ledgerOnly: number;
  };
}

function emptyEnrichment() {
  return { payee: false, notes: false, originRef: false, original: false, cleared: false };
}

function proposedEnrichment(target: TxnRow, line: ReconcileLineInput) {
  return {
    payee: !target.payeeName && Boolean(line.payee),
    notes: !target.notes && Boolean(line.notes),
    originRef: !target.originRef && Boolean(line.importedId),
    original: target.originalCurrency === null && line.originalCurrency !== undefined && line.originalAmountCents !== undefined,
    cleared: !target.cleared,
  };
}

/** Read once per run so a long statement costs no query per line. */
interface StatementLedger {
  account: typeof accounts.$inferSelect | undefined;
  accounts: Map<string, typeof accounts.$inferSelect>;
  /** The account's rows dated within the match window of any line, every state included. */
  own: TxnRow[];
  /** Other accounts' unreconciled, unlinked, uncategorised rows in the same window. */
  others: TxnRow[];
}

function readStatementLedger(db: DbOrTx, accountId: string, lines: readonly ReconcileLineInput[]): StatementLedger {
  const allAccounts = db.select().from(accounts).all();
  const dates = lines.map((line) => line.date).sort();
  if (dates.length === 0) {
    return { account: allAccounts.find((row) => row.id === accountId), accounts: new Map(allAccounts.map((row) => [row.id, row])), own: [], others: [] };
  }
  const from = addDays(dates[0]!, -MATCH_WINDOW_DAYS);
  const to = addDays(dates.at(-1)!, MATCH_WINDOW_DAYS);
  return {
    account: allAccounts.find((row) => row.id === accountId),
    accounts: new Map(allAccounts.map((row) => [row.id, row])),
    own: db.select().from(transactions).where(and(
      eq(transactions.accountId, accountId), gte(transactions.date, from), lte(transactions.date, to),
    )).orderBy(transactions.id).all(),
    others: db.select().from(transactions).where(and(
      ne(transactions.accountId, accountId),
      eq(transactions.reconciled, false),
      ordinaryUnlinked(),
      // A row the owner has categorised is a decision already made.
      isNull(transactions.categoryId),
      gte(transactions.date, from),
      lte(transactions.date, to),
    )).orderBy(transactions.id).all(),
  };
}

function nearLine(row: TxnRow, line: ReconcileLineInput): boolean {
  return row.date >= addDays(line.date, -MATCH_WINDOW_DAYS) && row.date <= addDays(line.date, MATCH_WINDOW_DAYS);
}

function ordinaryCandidates(ledger: StatementLedger, line: ReconcileLineInput, claimed: Set<string>): TxnRow[] {
  return ledger.own.filter((row) => !row.reconciled && row.transferGroupId === null && nearLine(row, line) && !claimed.has(row.id));
}

function transferCandidates(ledger: StatementLedger, line: ReconcileLineInput, claimed: Set<string>): TxnRow[] {
  return ledger.own.filter((row) => row.transferGroupId !== null && row.amountCents === line.amountCents
    && nearLine(row, line) && !claimed.has(row.id));
}

/** The fuzzy window skips locked rows (#42), so recognise them here or a reconciled payment books twice; the payee must agree. */
function reconciledCandidates(ledger: StatementLedger, line: ReconcileLineInput, claimed: Set<string>): TxnRow[] {
  const payee = line.payee?.trim().toLowerCase() ?? "";
  if (payee === "") return [];
  return ledger.own.filter((row) => row.reconciled && row.transferGroupId === null && row.amountCents === line.amountCents
    && nearLine(row, line) && !claimed.has(row.id) && row.payeeName?.trim().toLowerCase() === payee);
}

/** Two formats of one line can print different dates, so their ids differ; a stored statement row on a date this line prints, for the same amount, is that line. */
function statementTwinCandidates(ledger: StatementLedger, line: ReconcileLineInput, printedDates: readonly string[]): TxnRow[] {
  if (printedDates.length === 0) return [];
  return ledger.own.filter((row) => row.origin === "statement" && row.originRef !== null && row.amountCents === line.amountCents
    && nearLine(row, line) && (printedDates.includes(row.date) || printedDates.includes(row.date.slice(5))));
}

/** `findDedupeMatch` over the rows already read: exact by source identity, else the fuzzy window. */
function statementDedupeMatch(ledger: StatementLedger, accountId: string, line: ReconcileLineInput, claimed: Set<string>) {
  const open = (row: TxnRow) => !row.reconciled && row.transferGroupId === null;
  return matchDedupe({
    accountId,
    signedAmount: line.amountCents,
    date: line.date,
    originRef: line.importedId,
    payeeName: line.payee,
    source: "statement",
    claimedIds: claimed,
  }, {
    // Rows holding this id may sit outside the window; a run claims those through `alreadyImportedByOriginRef` before it gets here.
    exactRows: () => ledger.own.filter((row) => open(row) && row.originRef === line.importedId),
    windowRows: () => ledger.own.filter((row) => open(row) && nearLine(row, line)),
  });
}

function nearestTies(rows: TxnRow[], date: string): TxnRow[] {
  if (rows.length < 2) return rows;
  const nearest = Math.min(
    ...rows.map((row) => Math.abs(dayDiff(row.date, date))),
  );
  return rows
    .filter((row) => Math.abs(dayDiff(row.date, date)) === nearest)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Needs the exact opposite amount and strong payment wording; ties at the nearest date stay ambiguous. */
function proposedTransferCandidates(ledger: StatementLedger, line: ReconcileLineInput): TxnRow[] {
  if (line.amountCents === 0) return [];
  const sourceAccount = ledger.account;
  if (!sourceAccount) return [];
  const rows = ledger.others.filter((row) => row.amountCents === -line.amountCents && nearLine(row, line));
  if (rows.length === 0) return [];

  const sourceIsCard = sourceAccount.kind === "credit_card";
  // Wording on either side proposes; the other leg may be an SMS capture, manual entry or statement line.
  const lineSignal = detectCardPayment({
    payeeName: line.payee,
    notes: line.notes,
    amountCents: line.amountCents,
    accountKind: sourceAccount.kind,
  });
  return nearestTies(
    rows.filter((row) => {
      const candidateAccount = ledger.accounts.get(row.accountId);
      if (!candidateAccount || candidateAccount.archived) return false;
      const candidateIsCard = candidateAccount.kind === "credit_card";
      if (sourceIsCard === candidateIsCard) return false;
      if (lineSignal) return true;
      return detectCardPayment({
        payeeName: row.payeeName,
        notes: row.notes,
        amountCents: row.amountCents,
        accountKind: candidateAccount.kind,
      }) !== null;
    }),
    line.date,
  );
}

/** A synthesised card-payment leg: `origin: 'transfer'`, uncleared, no statement identity yet. */
function synthesisedLegToConfirm(db: DbOrTx, id: string): TxnRow | undefined {
  const row = db.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!row) return undefined;
  if (row.origin !== "transfer" || row.cleared || row.reconciled || row.originRef !== null) {
    return undefined;
  }
  return row;
}

/** A unique 2- or 3-row same-day sum, bounded to avoid an open-ended subset-sum search. */
function splitCandidates(
  rows: TxnRow[],
  line: ReconcileLineInput,
  budget: SplitSearchBudget,
): SplitSearchResult {
  const sameDaySameDirection = rows
    .filter(
      (row) =>
        row.date === line.date &&
        Math.sign(row.amountCents) === Math.sign(line.amountCents),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const eligibleTransactionIds = new Set(
    sameDaySameDirection.map((row) => row.id),
  );
  if (sameDaySameDirection.length > MAX_SPLIT_CANDIDATES) {
    return {
      matches: [],
      eligibleTransactionIds,
      tooManyRows: true,
      budgetExhausted: false,
      truncated: true,
    };
  }

  const out: TxnRow[][] = [];
  const seen = new Set<string>();
  const indicesByAmount = new Map<number, number[]>();
  for (let index = 0; index < sameDaySameDirection.length; index++) {
    const amount = sameDaySameDirection[index]!.amountCents;
    const indices = indicesByAmount.get(amount) ?? [];
    indices.push(index);
    indicesByAmount.set(amount, indices);
  }
  const add = (candidate: TxnRow[]) => {
    const key = candidate.map((row) => row.id).join("\u0000");
    if (seen.has(key)) return;
    seen.add(key);
    out.push(candidate);
  };
  const spendWork = () => {
    if (budget.remaining === 0) return false;
    budget.remaining--;
    return true;
  };
  const firstIndexAfter = (indices: number[], minimum: number) => {
    let low = 0;
    let high = indices.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (indices[middle]! <= minimum) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  // O(n² log n). Two third rows already prove ambiguity, so at most two are inspected per pair, and every inspection spends the request-wide budget.
  for (let i = 0; i < sameDaySameDirection.length; i++) {
    for (let j = i + 1; j < sameDaySameDirection.length; j++) {
      if (!spendWork()) {
        return {
          matches: out,
          eligibleTransactionIds,
          tooManyRows: false,
          budgetExhausted: true,
          truncated: true,
        };
      }
      const a = sameDaySameDirection[i]!;
      const b = sameDaySameDirection[j]!;
      if (a.amountCents + b.amountCents === line.amountCents) add([a, b]);
      if (out.length > 1) {
        return {
          matches: out,
          eligibleTransactionIds,
          tooManyRows: false,
          budgetExhausted: false,
          truncated: true,
        };
      }
      const needed = line.amountCents - a.amountCents - b.amountCents;
      const thirdIndices = indicesByAmount.get(needed) ?? [];
      let position = firstIndexAfter(thirdIndices, j);
      while (position < thirdIndices.length && out.length < 2) {
        if (!spendWork()) {
          return {
            matches: out,
            eligibleTransactionIds,
            tooManyRows: false,
            budgetExhausted: true,
            truncated: true,
          };
        }
        const k = thirdIndices[position]!;
        add([a, b, sameDaySameDirection[k]!]);
        position++;
      }
      if (out.length > 1) {
        return {
          matches: out,
          eligibleTransactionIds,
          tooManyRows: false,
          budgetExhausted: false,
          truncated: true,
        };
      }
    }
  }
  return {
    matches: out,
    eligibleTransactionIds,
    tooManyRows: false,
    budgetExhausted: false,
    truncated: false,
  };
}

/** Read-only. One-row matches go through `matchDedupe` to keep its guards; ambiguity is surfaced, never broken arbitrarily. `printedDates` holds, by lineId, the dates an uploaded line prints. */
export function buildStatementReconciliation(
  db: Db,
  accountId: string,
  lines: ReconcileLineInput[],
  printedDates: ReadonlyMap<string, readonly string[]> = new Map(),
): StatementReconciliationReport {
  const claimed = new Set<string>();
  const reconciled: Array<ReconciledLine | undefined> = Array(lines.length);
  const pendingSplit: number[] = [];
  const contentCounts = new Map<string, number>();
  for (const line of lines) {
    contentCounts.set(line.importedId, (contentCounts.get(line.importedId) ?? 0) + 1);
  }
  const ledger = readStatementLedger(db, accountId, lines);
  // A content id from an earlier import is authoritative even on a locked row.
  const alreadyImportedByOriginRef = new Map(
    (lines.length === 0
      ? []
      : db
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.accountId, accountId),
              inArray(transactions.originRef, lines.map((line) => line.importedId)),
            ),
          )
          .all()
    ).map((row) => [row.originRef, row] as const),
  );
  // Claimed first: an earlier equal-amount line must not take a row a later line owns by identity.
  for (const row of alreadyImportedByOriginRef.values()) claimed.add(row.id);

  // A line with one twin left takes it first, so a line printing two dates cannot take the row of a line that prints only one.
  const twins = new Map<number, TxnRow[]>();
  for (const [index, line] of lines.entries()) {
    if ((contentCounts.get(line.importedId) ?? 0) > 1 || alreadyImportedByOriginRef.has(line.importedId)) continue;
    const candidates = statementTwinCandidates(ledger, line, printedDates.get(line.lineId) ?? []).filter((row) => !claimed.has(row.id));
    if (candidates.length > 0) twins.set(index, candidates);
  }
  for (let settled = true; settled;) {
    settled = false;
    for (const [index, candidates] of twins) {
      const open = candidates.filter((row) => !claimed.has(row.id));
      if (open.length > 1) continue;
      twins.delete(index);
      if (open.length === 0) continue;
      claimed.add(open[0]!.id);
      reconciled[index] = { line: lines[index]!, status: "matched", matchType: "already-imported", transactionIds: [open[0]!.id], enrichment: emptyEnrichment() };
      settled = true;
    }
  }
  for (const [index, candidates] of twins) {
    reconciled[index] = {
      line: lines[index]!,
      status: "ambiguous",
      matchType: "exact",
      candidateTransactionIds: candidates.filter((row) => !claimed.has(row.id)).map((row) => [row.id]),
      reason: "Several imported statement rows on a date this line prints have its amount; review them individually before saving.",
    };
  }

  // Phase one: direct matches win across the whole statement, so a split never consumes a row a later line matches directly.
  for (const [index, line] of lines.entries()) {
    if (reconciled[index]) continue;
    if ((contentCounts.get(line.importedId) ?? 0) > 1) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: "exact",
        candidateTransactionIds: [],
        reason:
          "This statement contains indistinguishable duplicate rows; review them individually before saving.",
      };
      continue;
    }
    const alreadyImported = alreadyImportedByOriginRef.get(line.importedId);
    if (alreadyImported) {
      claimed.add(alreadyImported.id);
      reconciled[index] = {
        line,
        status: "matched",
        matchType: "already-imported",
        transactionIds: [alreadyImported.id],
        enrichment: emptyEnrichment(),
      };
      continue;
    }

    // The dedupe matcher excludes transfers from enrichment, so legs need their own recognition.
    const transferTies = nearestTies(
      transferCandidates(ledger, line, claimed),
      line.date,
    );
    if (transferTies.length > 1) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: "transfer",
        candidateTransactionIds: transferTies.map((row) => [row.id]),
      };
      continue;
    }
    if (transferTies.length === 1) {
      claimed.add(transferTies[0]!.id);
      reconciled[index] = {
        line,
        status: "matched",
        matchType: "transfer",
        transactionIds: [transferTies[0]!.id],
        enrichment: emptyEnrichment(),
      };
      continue;
    }

    const one = statementDedupeMatch(ledger, accountId, line, claimed);
    if (!one.matched && one.ambiguous) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: one.matchType,
        candidateTransactionIds: one.candidates.map((row) => [row.id]),
      };
      continue;
    }
    if (one.matched) {
      reconciled[index] = {
        line,
        status: "matched",
        matchType: one.matchType,
        transactionIds: [one.target.id],
        enrichment: proposedEnrichment(one.target, line),
      };
      continue;
    }

    // Last in phase one: a locked row can only be recognised, so every tier that can act goes first. It still outranks the speculative split search.
    const lockedTies = nearestTies(
      reconciledCandidates(ledger, line, claimed),
      line.date,
    );
    if (lockedTies.length > 1) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: "reconciled",
        candidateTransactionIds: lockedTies.map((row) => [row.id]),
        reason:
          "Several reconciled ledger rows match this line; review them individually before saving.",
      };
      continue;
    }
    if (lockedTies.length === 1) {
      claimed.add(lockedTies[0]!.id);
      reconciled[index] = {
        line,
        status: "matched",
        matchType: "reconciled",
        transactionIds: [lockedTies[0]!.id],
        enrichment: emptyEnrichment(),
      };
      continue;
    }

    pendingSplit.push(index);
  }

  // Phase two: stable search order keeps budget exhaustion independent of row order, and no split row is claimed until all competition is known.
  const splitBudget: SplitSearchBudget = {
    remaining: MAX_SPLIT_SEARCH_WORK,
  };
  const splitSearches = [...pendingSplit]
    .sort((left, right) =>
      lines[left]!.lineId.localeCompare(lines[right]!.lineId),
    )
    .map((index) => {
      const line = lines[index]!;
      return {
        index,
        line,
        split: splitCandidates(
          ordinaryCandidates(ledger, line, claimed),
          line,
          splitBudget,
        ),
      };
    });

  // A search that stopped early indexes all eligible rows: a match touching one cannot prove exclusivity and fails closed.
  const knownOwners = new Map<string, Set<number>>();
  const uncertainOwners = new Map<string, Set<number>>();
  const addOwner = (
    target: Map<string, Set<number>>,
    transactionId: string,
    lineIndex: number,
  ) => {
    const owners = target.get(transactionId) ?? new Set<number>();
    owners.add(lineIndex);
    target.set(transactionId, owners);
  };
  for (const search of splitSearches) {
    for (const candidate of search.split.matches) {
      for (const row of candidate) addOwner(knownOwners, row.id, search.index);
    }
    if (
      search.split.tooManyRows ||
      search.split.budgetExhausted ||
      search.split.truncated
    ) {
      for (const transactionId of search.split.eligibleTransactionIds) {
        addOwner(uncertainOwners, transactionId, search.index);
      }
    }
  }

  const conflicts = new Set<number>();
  const uncertainConflicts = new Set<number>();
  for (const search of splitSearches) {
    if (
      search.split.matches.length !== 1 ||
      search.split.tooManyRows ||
      search.split.budgetExhausted ||
      search.split.truncated
    ) {
      continue;
    }
    for (const row of search.split.matches[0]!) {
      for (const owner of knownOwners.get(row.id) ?? []) {
        if (owner === search.index) continue;
        conflicts.add(search.index);
        conflicts.add(owner);
      }
      for (const owner of uncertainOwners.get(row.id) ?? []) {
        if (owner === search.index) continue;
        conflicts.add(search.index);
        conflicts.add(owner);
        uncertainConflicts.add(search.index);
      }
    }
  }

  // One existing leg cannot be proposed to two lines; that competition is ambiguous.
  const transferSearches = new Map<number, TxnRow[]>();
  const transferOwners = new Map<string, Set<number>>();
  for (const search of splitSearches) {
    if (
      search.split.matches.length !== 0 ||
      search.split.tooManyRows ||
      search.split.budgetExhausted
    ) {
      continue;
    }
    const candidates = proposedTransferCandidates(ledger, search.line);
    transferSearches.set(search.index, candidates);
    for (const candidate of candidates) {
      addOwner(transferOwners, candidate.id, search.index);
    }
  }

  for (const search of splitSearches) {
    const { index, line, split } = search;
    const candidateTransactionIds = split.matches.map((set) =>
      set.map((row) => row.id),
    );
    if (split.tooManyRows) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: "split",
        candidateTransactionIds,
        reason:
          "Too many same-day ledger rows to safely determine a unique split match.",
      };
      continue;
    }
    if (split.budgetExhausted) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: "split",
        candidateTransactionIds,
        reason:
          "The statement-wide split search work limit was reached before this line could be resolved safely.",
      };
      continue;
    }
    if (split.matches.length > 1) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: "split",
        candidateTransactionIds,
        reason: "Multiple valid ledger split combinations match this line.",
      };
      continue;
    }
    if (split.matches.length === 0) {
      const transferRows = transferSearches.get(index) ?? [];
      const reused = transferRows.some(
        (row) => (transferOwners.get(row.id)?.size ?? 0) > 1,
      );
      if (transferRows.length > 1 || reused) {
        reconciled[index] = {
          line,
          status: "ambiguous",
          matchType: "transfer",
          candidateTransactionIds: transferRows.map((row) => [row.id]),
          reason: reused
            ? "An opposite-account statement payment is also a candidate for another statement line."
            : "Multiple equally near opposite-account statement payments match this line.",
        };
      } else if (transferRows.length === 1) {
        reconciled[index] = {
          line,
          status: "missing",
          proposedTransfer: {
            transactionId: transferRows[0]!.id,
            accountId: transferRows[0]!.accountId,
          },
        };
      } else {
        reconciled[index] = { line, status: "missing" };
      }
      continue;
    }
    if (conflicts.has(index)) {
      reconciled[index] = {
        line,
        status: "ambiguous",
        matchType: "split",
        candidateTransactionIds,
        reason: uncertainConflicts.has(index)
          ? "This split uses ledger rows that could also be needed by another statement line whose split search could not be completed safely."
          : "This split reuses ledger rows that are also candidates for another statement line.",
      };
      continue;
    }

    for (const row of split.matches[0]!) claimed.add(row.id);
    reconciled[index] = {
      line,
      status: "matched",
      matchType: "split",
      transactionIds: split.matches[0]!.map((row) => row.id),
      enrichment: emptyEnrichment(),
    };
  }

  const resolved = reconciled.map(
    (item, index) =>
      item ?? { line: lines[index]!, status: "missing" as const },
  );

  const dates = lines.map((line) => line.date).sort();
  const ledgerRows =
    dates.length === 0
      ? []
      : db
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.accountId, accountId),
              eq(transactions.reconciled, false),
              isNull(transactions.transferGroupId),
              gte(transactions.date, dates[0]!),
              lte(transactions.date, dates[dates.length - 1]!),
            ),
          )
          .all();
  const ledgerOnly = ledgerRows
    .filter((row) => !claimed.has(row.id))
    .map((row) => ({
      transactionId: row.id,
      date: row.date,
      amountCents: row.amountCents,
      payee: row.payeeName,
      notes: row.notes,
    }));
  const counts = {
    matched: resolved.filter((line) => line.status === "matched").length,
    ambiguous: resolved.filter((line) => line.status === "ambiguous").length,
    missing: resolved.filter((line) => line.status === "missing").length,
    ledgerOnly: ledgerOnly.length,
  };
  return { accountId, lines: resolved, ledgerOnly, counts };
}

export interface ConfirmStatementResult {
  created: number;
  enriched: number;
  skipped: number;
  createdIds: string[];
  createdRows: {
    lineId: string;
    transactionId: string;
    categoryId: string | null;
    categorySource: "person" | "rule" | "learned" | "hint" | "dictionary" | "history" | "none";
  }[];
}

/** Rebuilds the report at confirm time and books only selected rows still `missing` or plausibly new, so stale or model-guessed ids cannot widen the write. */
export function confirmStatementReconciliation(
  db: Db,
  accountId: string,
  lines: ReconcileLineInput[],
  selectedMissingLineIds: Set<string>,
  enrichMatched = true,
  refuseConversions = false,
): ConfirmStatementResult {
  const built = buildStatementReconciliation(db, accountId, lines);
  // A selected "maybe already there" line is the caller's call and books as a new row.
  // A repeated source identity or a tied transfer never books: one would claim one identity twice, the other count a transfer as flow.
  const bookableAmbiguity = new Set(["fuzzy-amount", "split", "reconciled"]);
  const report = {
    ...built,
    lines: built.lines.map((item): ReconciledLine =>
      item.status === "ambiguous" && bookableAmbiguity.has(item.matchType) && selectedMissingLineIds.has(item.line.lineId)
        ? { line: item.line, status: "missing" }
        : item),
  };
  const createdIds: string[] = [];
  const createdRows: ConfirmStatementResult["createdRows"] = [];
  let enriched = 0;
  const skipped = report.lines.filter(
    (item) =>
      item.status === "missing" &&
      !selectedMissingLineIds.has(item.line.lineId),
  ).length;
  const at = nowMs();

  const hasAction = report.lines.some((item) => {
    if (item.status === "missing") {
      return selectedMissingLineIds.has(item.line.lineId);
    }
    if (
      enrichMatched &&
      item.status === "matched" &&
      item.matchType === "transfer" &&
      item.transactionIds.length === 1
    ) {
      return synthesisedLegToConfirm(db, item.transactionIds[0]!) !== undefined;
    }
    return (
      enrichMatched &&
      item.status === "matched" &&
      item.transactionIds.length === 1 &&
      item.matchType !== "transfer" &&
      item.matchType !== "already-imported" &&
      Object.values(item.enrichment).some(Boolean)
    );
  });
  if (!hasAction) {
    return { created: 0, enriched: 0, skipped, createdIds, createdRows };
  }

  recordCommand(db, (tx) => {
    const compiledRules = compileEnabled(tx);
    const categoryNames = tx.select({ id: categories.id, name: categories.name }).from(categories).all();
    const accountKind = tx.select({ kind: accounts.kind }).from(accounts).where(eq(accounts.id, accountId)).get()?.kind ?? "";
    const householdNames = listUsers(db).map((user) => user.name);
    if (refuseConversions) {
      const converting = report.lines
        .filter((item) => item.status === "missing" && item.proposedTransfer && selectedMissingLineIds.has(item.line.lineId))
        .map((item) => item.line.lineId);
      if (converting.length > 0) {
        throw new DomainError(
          `Lines ${converting.join(", ")} would convert a stored row into a transfer, which a person must judge.`,
          409,
          "conversion_requires_review",
          { lineIds: converting },
        );
      }
    }
    for (const item of report.lines) {
      if (item.status === "missing") {
        if (!selectedMissingLineIds.has(item.line.lineId)) {
          continue;
        }
        if (item.proposedTransfer) {
          // The report is a proposal: re-check for the same sole candidate inside the transaction.
          const freshCandidates = proposedTransferCandidates(readStatementLedger(tx, accountId, [item.line]), item.line);
          if (
            freshCandidates.length !== 1 ||
            freshCandidates[0]!.id !== item.proposedTransfer.transactionId ||
            freshCandidates[0]!.accountId !== item.proposedTransfer.accountId
          ) {
            continue;
          }
          const existing = freshCandidates[0]!;
          const id = newId();
          const transferGroupId = newId();
          const existingNext = {
            ...existing,
            categoryId: null,
            transferAccountId: accountId,
            transferGroupId,
            updatedAt: at,
          };
          const newLeg = {
            id,
            accountId,
            categoryId: null,
            payeeName: item.line.payee,
            amountCents: item.line.amountCents,
            // The imported leg stays authoritative for the shared date and notes; this leg keeps its own originRef.
            date: existing.date,
            notes: existing.notes,
            cleared: true,
            reconciled: false,
            origin: "statement" as const,
            originRef: item.line.importedId,
            transferAccountId: existing.accountId,
            transferGroupId,
            createdAt: at,
            updatedAt: at,
          };
          tx.update(transactions)
            .set(writableTransaction(existingNext))
            .where(eq(transactions.id, existing.id))
            .run();

          insertTransactionRow(tx, newLeg);

          createdIds.push(id);
          createdRows.push({ lineId: item.line.lineId, transactionId: id, categoryId: null, categorySource: "none" });
          continue;
        }
        const id = newId();
        const row = {
          id,
          accountId,
          categoryId: null,
          payeeName: item.line.payee,
          amountCents: item.line.amountCents,
          date: item.line.date,
          notes: item.line.notes,
          cleared: true,
          reconciled: false,
          origin: "statement" as const,
          originRef: item.line.importedId,
          originalAmountCents: item.line.originalAmountCents ?? null,
          originalCurrency: item.line.originalCurrency ?? null,
          transferAccountId: null,
          transferGroupId: null,
          createdAt: at,
          updatedAt: at,
        };
        const counterpartAccountId = unambiguousCounterpart(tx, row);
        if (counterpartAccountId) {
          insertTransactionRow(tx, row);
          const converted = convertToTransfer(tx, id, counterpartAccountId);
          if (converted.ok) {
            createdIds.push(id);
            createdRows.push({ lineId: item.line.lineId, transactionId: id, categoryId: null, categorySource: "none" });
            continue;
          }
        }
        const chosen = item.line.categoryId !== undefined;
        const { txn: ruled, trace } = chosen
          ? runRulesForWriteTraced(tx, { ...row, categoryId: item.line.categoryId ?? null }, STATEMENT_EXPLICIT_WITH_CATEGORY, compiledRules)
          : runRulesForWriteTraced(tx, row, STATEMENT_EXPLICIT_FIELDS, compiledRules);
        const resolved = chosen
          ? { categoryId: item.line.categoryId ?? null, source: "person" as const }
          : resolveCategory(tx, { ruledCategoryId: ruled.categoryId,
            hint: item.line.categoryHint, payeeName: ruled.payeeName, categories: categoryNames,
            charge: { notes: ruled.notes ?? null, amountCents: row.amountCents, accountKind } });
        const categoryId = resolved.categoryId;
        const categoryRule = trace.findLast(application => application.changes.some(
          change => change.field === "categoryId" && change.after === categoryId));
        const categorySource = resolved.source === "rule" && categoryRule?.triggerType === "learned"
          ? "learned" : resolved.source;
        const categorized = { ...row, payeeName: ruled.payeeName ?? null,
          notes: ruled.notes ?? null, categoryId };
        if (counterpartAccountId) {
          tx.update(transactions).set(categorized).where(eq(transactions.id, id)).run();
        } else {
          insertTransactionRow(tx, categorized);
        }
        const paired = pairOwnTransfer(db, id, {
          bankRef: null, text: `${item.line.payee ?? ""} ${item.line.notes ?? ""}`,
          selfTransfer: normalizePayee(item.line.payee, householdNames).isSelf,
        });
        createdIds.push(id);
        createdRows.push(paired
          ? { lineId: item.line.lineId, transactionId: id, categoryId: null, categorySource: "none" }
          : { lineId: item.line.lineId, transactionId: id, categoryId, categorySource });
        continue;
      }
      if (
        enrichMatched &&
        item.status === "matched" &&
        item.matchType === "transfer" &&
        item.transactionIds.length === 1
      ) {
        // The card statement confirms the synthesised leg: it takes the statement's identity and clears.
        const leg = synthesisedLegToConfirm(tx, item.transactionIds[0]!);
        if (!leg) continue;
        const next = {
          ...leg,
          payeeName: leg.payeeName ?? item.line.payee,
          cleared: true,
          origin: "statement" as const,
          originRef: item.line.importedId,
          updatedAt: at,
        };
        updateTransactionRow(tx, next);

        enriched++;
        continue;
      }
      if (
        !enrichMatched ||
        item.status !== "matched" ||
        item.transactionIds.length !== 1 ||
        item.matchType === "transfer" ||
        item.matchType === "already-imported"
      ) {
        continue;
      }
      const target = tx
        .select()
        .from(transactions)
        .where(eq(transactions.id, item.transactionIds[0]!))
        .get();
      if (!target || target.reconciled || target.transferGroupId) continue;
      const next = {
        ...target,
        payeeName: target.payeeName || item.line.payee,
        notes: target.notes || item.line.notes,
        originRef: target.originRef || item.line.importedId,
        originalAmountCents: target.originalCurrency === null ? item.line.originalAmountCents ?? null : target.originalAmountCents,
        originalCurrency: target.originalCurrency === null ? item.line.originalCurrency ?? null : target.originalCurrency,
        cleared: true,
        updatedAt: at,
      };
      if (
        next.payeeName === target.payeeName &&
        next.notes === target.notes &&
        next.originRef === target.originRef &&
        next.originalCurrency === target.originalCurrency &&
        target.cleared
      ) {
        continue;
      }
      updateTransactionRow(tx, next);

      enriched++;
    }
  });

  return {
    created: createdIds.length,
    enriched,
    skipped,
    createdIds,
    createdRows,
  };
}
