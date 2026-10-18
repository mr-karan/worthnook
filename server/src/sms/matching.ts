import { createHash } from "node:crypto";

import { and, eq, gte, isNull, lte } from "drizzle-orm";

import type { SmsCandidate } from "../ai/sms_parser.ts";
import type { Db } from "../db/index.ts";
import { transactions } from "../db/schema.ts";
import { addDays, dayDiff } from "../time.ts";

export const MATCH_WINDOW_DAYS = 7;

type TxnRow = typeof transactions.$inferSelect;

/** The `origin` a row booked from that feed carries. */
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

/**
 * Shortest string read as a bank reference. UPI Ref, RRN and UTR are 12-16 characters; shorter
 * fragments (amount, date, card last-4) appear in most messages and name no one payment.
 */
const MIN_BANK_REF_CHARS = 6;

/**
 * The bank reference, only when the raw SMS printed it. `bankRef` comes from the LLM and becomes
 * an exact source identity in {@link stableSmsId}, so a hallucinated one would collide distinct
 * payments. Only the message text is evidence.
 */
export function verifiedBankRef(body: string, bankRef: string | null): string | null {
  const ref = bankRef?.trim() ?? "";
  const normalized = ref.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (normalized.length < MIN_BANK_REF_CHARS) return null;
  return body.toUpperCase().replace(/[^A-Z0-9]/g, "").includes(normalized) ? normalized : null;
}

/**
 * Stable import-dedupe key for an SMS: the bank reference when the message carries it, else a
 * content hash of sender and body.
 */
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

/**
 * Resolves an accountId only when `accountHint` normalizes to exactly one account name; a fuzzy
 * guess would enrich the wrong account.
 */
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

/**
 * Finds the existing row this SMS describes so the caller can enrich it instead of booking it twice.
 *
 * Pass 1 is exact originRef with no date window, because the fuzzy window cannot see a correction
 * re-sent weeks later; `idx_tx_origin_ref` allows at most one row per (account, originRef). Pass 2
 * is the fuzzy window: same account, within MATCH_WINDOW_DAYS, top-level rows.
 *
 * `matchType` says how far the caller may trust the result:
 *   - "exact" is an evidence identity, so a caller may dedupe on it silently.
 *   - "fuzzy-amount" is a guess: equal debits days apart at different shops look identical, so a
 *     writer needs more evidence (the SMS path needs the same payee within two days). A row another feed
 *     identified stays in the pool only when the payee agrees; `opts.source` separates that from
 *     this feed's own next payment.
 * A fuzzy-date claim (any amount in the window) is reported as no-match.
 */
export function findDedupeMatch(
  db: Db,
  opts: {
    accountId: string;
    signedAmount: number;
    date: string;
    originRef: string;
    payeeName: string | null;
    /** Separates a row this feed identified (its next payment) from another feed's. */
    source: EvidenceSource;
    claimedIds?: Set<string>;
  },
): DedupeMatch {
  const claimed = opts.claimedIds ?? new Set<string>();
  if (opts.originRef) {
    const exactRows = db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.accountId, opts.accountId),
          eq(transactions.originRef, opts.originRef),
          eq(transactions.reconciled, false),
          isNull(transactions.transferGroupId),
        ),
      )
      .orderBy(transactions.id)
      .all();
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

  const lo = addDays(opts.date, -MATCH_WINDOW_DAYS);
  const hi = addDays(opts.date, MATCH_WINDOW_DAYS);
  const windowRows = db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, opts.accountId),
        // A reconciled (locked) row must not be claimed by a later import.
        eq(transactions.reconciled, false),
        // A transfer leg must never claim a real purchase SMS.
        isNull(transactions.transferGroupId),
        gte(transactions.date, lo),
        lte(transactions.date, hi),
      ),
    )
    .all();

  const availableRows = windowRows.filter((row) => !claimed.has(row.id));

  const normalizedPayee = opts.payeeName?.trim().toLowerCase() ?? "";
  const eligible = (row: TxnRow) =>
    row.amountCents === opts.signedAmount &&
    Math.abs(dayDiff(row.date, opts.date)) <= MATCH_WINDOW_DAYS;
  const samePayee = (row: TxnRow) =>
    normalizedPayee !== "" &&
    row.payeeName?.trim().toLowerCase() === normalizedPayee;

  // Nothing has identified these rows, so an equal amount alone is enough to offer one.
  const unclaimed = availableRows.filter((row) => !row.originRef && eligible(row));

  // A row holds ONE source identity, so an SMS and a statement line for one purchase can never
  // agree on it; refusing to look books the payment twice. Equal amounts cannot tell two shops
  // apart, so cross-feed pairing needs the payee to agree. A row this feed identified is never a
  // candidate: its next line is its next payment.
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
