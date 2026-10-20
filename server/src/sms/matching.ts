import { createHash } from "node:crypto";

import { and, eq, gte, isNull, lte } from "drizzle-orm";

import type { SmsCandidate } from "../ai/sms_parser.ts";
import type { Db } from "../db/index.ts";
import { transactions } from "../db/schema.ts";
import { addDays, dayDiff } from "../time.ts";

export const MATCH_WINDOW_DAYS = 7;

type TxnRow = typeof transactions.$inferSelect;

export type EvidenceSource = "sms" | "statement";

export type DedupeMatch =
  | { matched: true; target: TxnRow; matchType: "exact" | "fuzzy-amount" }
  | {
      matched: false;
      ambiguous: true;
      candidates: TxnRow[];
      matchType: "exact" | "fuzzy-amount";
    }
  | { matched: false; ambiguous?: false };

/** A shorter string is a fragment (amount, date, card last-4) that appears in most messages and names no one payment. */
const MIN_BANK_REF_CHARS = 6;

/** Stripping punctuation turns "1,23,456.78" or "16-09-2026" into a plausible reference, so these shapes are refused first. */
const AMOUNT_SHAPE = /^(?:(?:rs\.?|inr|₹)\s*)?(?:\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+\.\d{1,2})$/i;
const DATE_SHAPE = /^\d{1,4}[-/.](?:\d{1,2}|[a-z]{3})[-/.]\d{2,4}$/i;

/** Only a reference the raw SMS printed counts: a hallucinated model `bankRef` would become a source identity and collide distinct payments. */
export function verifiedBankRef(body: string, bankRef: string | null): string | null {
  const ref = bankRef?.trim() ?? "";
  if (AMOUNT_SHAPE.test(ref) || DATE_SHAPE.test(ref)) return null;
  const normalized = ref.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (normalized.length < MIN_BANK_REF_CHARS) return null;
  return body.toUpperCase().replace(/[^A-Z0-9]/g, "").includes(normalized) ? normalized : null;
}

/** The bank reference when the message carries it, else a content hash of sender and body. */
export function stableSmsId(
  sender: string,
  body: string,
  candidate: Pick<SmsCandidate, "bankRef"> = { bankRef: null },
): string {
  const ref = verifiedBankRef(body, candidate.bankRef);
  if (ref) return `sms:ref:${ref}`;
  const hash = createHash("sha1").update(`${sender}\n${body}`).digest("hex");
  return `sms:${hash}`;
}

/** Resolves only when the hint normalizes to exactly one account name; a fuzzy guess would enrich the wrong account. */
export function resolveAccountId(
  accts: { id: string; name: string }[],
  hint: string | null,
): string | null {
  const h = normalizeName(hint);
  if (h === "") return null;
  const hits = accts.filter((a) => normalizeName(a.name) === h);
  return hits.length === 1 ? hits[0]!.id : null;
}

function normalizeName(v: string | null | undefined): string {
  return (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export interface DedupeOptions {
  accountId: string;
  signedAmount: number;
  date: string;
  originRef: string;
  payeeName: string | null;
  /** Separates a row this feed identified (its next payment) from another feed's. */
  source: EvidenceSource;
  claimedIds?: Set<string>;
}

/** "exact" is an evidence identity a caller may dedupe on silently; "fuzzy-amount" is a guess that needs more evidence before a write. */
export function findDedupeMatch(db: Db, opts: DedupeOptions): DedupeMatch {
  return matchDedupe(opts, {
    // No date window: the fuzzy window cannot see a correction re-sent weeks later.
    exactRows: () => opts.originRef
      ? db.select().from(transactions).where(and(
        eq(transactions.accountId, opts.accountId),
        eq(transactions.originRef, opts.originRef),
        eq(transactions.reconciled, false),
        isNull(transactions.transferGroupId),
      )).orderBy(transactions.id).all()
      : [],
    windowRows: () => db.select().from(transactions).where(and(
      eq(transactions.accountId, opts.accountId),
      // A reconciled (locked) row must not be claimed by a later import.
      eq(transactions.reconciled, false),
      // A transfer leg must never claim a real purchase SMS.
      isNull(transactions.transferGroupId),
      gte(transactions.date, addDays(opts.date, -MATCH_WINDOW_DAYS)),
      lte(transactions.date, addDays(opts.date, MATCH_WINDOW_DAYS)),
    )).all(),
  });
}

/** The rows `findDedupeMatch` reads: unreconciled, non-transfer rows of the account, by source identity (ordered by id) and within the date window. */
export interface DedupeRows {
  exactRows: () => TxnRow[];
  windowRows: () => TxnRow[];
}

/** The matching rules over rows a caller already read, so a statement run reads its account once instead of once per line. */
export function matchDedupe(opts: DedupeOptions, rows: DedupeRows): DedupeMatch {
  const claimed = opts.claimedIds ?? new Set<string>();
  if (opts.originRef) {
    const exactRows = rows.exactRows();
    if (exactRows.length > 0) {
      const available = exactRows.filter((row) => !claimed.has(row.id));
      if (available.length > 1) {
        return {
          matched: false,
          ambiguous: true,
          candidates: available,
          matchType: "exact",
        };
      }
      if (available.length === 1) {
        claimed.add(available[0]!.id);
        return { matched: true, target: available[0]!, matchType: "exact" };
      }
    }
  }

  const availableRows = rows.windowRows().filter((row) => !claimed.has(row.id));

  const normalizedPayee = opts.payeeName?.trim().toLowerCase() ?? "";
  const eligible = (row: TxnRow) =>
    row.amountCents === opts.signedAmount &&
    Math.abs(dayDiff(row.date, opts.date)) <= MATCH_WINDOW_DAYS;
  const samePayee = (row: TxnRow) =>
    normalizedPayee !== "" &&
    row.payeeName?.trim().toLowerCase() === normalizedPayee;

  // Nothing has identified these rows, so an equal amount alone is enough to offer one.
  const unclaimed = availableRows.filter((row) => !row.originRef && eligible(row));

  // A row holds one source identity, so another feed's row pairs only when the payee agrees; this feed's own row is its next payment.
  const otherFeed = availableRows.filter(
    (row) =>
      row.originRef !== null &&
      row.origin !== opts.source &&
      eligible(row) &&
      samePayee(row),
  );

  // Ties are surfaced, not broken, so no caller silently attaches one of two identical same-day charges.
  const named = [...unclaimed.filter(samePayee), ...otherFeed];
  const pool = named.length > 0 ? named : unclaimed;
  // A fuzzy-date-only match is not actionable for dedupe: claiming it would suppress a real spend.
  if (pool.length === 0) return { matched: false };

  const nearestDistance = Math.min(
    ...pool.map((row) => Math.abs(dayDiff(row.date, opts.date))),
  );
  const tied = pool.filter(
    (row) => Math.abs(dayDiff(row.date, opts.date)) === nearestDistance,
  );
  if (tied.length > 1) {
    return {
      matched: false,
      ambiguous: true,
      candidates: tied.sort((a, b) => a.id.localeCompare(b.id)),
      matchType: "fuzzy-amount",
    };
  }

  claimed.add(tied[0]!.id);
  return { matched: true, target: tied[0]!, matchType: "fuzzy-amount" };
}
