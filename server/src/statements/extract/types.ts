/** One line of the file as extracted, before anything structures it. */
export interface SourceLine {
  /** What the model reads: a PDF line, or a table row's cells joined by " | ". */
  text: string;
  /** A table row's raw cells; null for PDF text. Grounding reads each cell as a figure. */
  cells: string[] | null;
}

/** Dates are `YYYY-MM-DD`, or `MM-DD` where the line prints no year; figures are unsigned minor units. */
export interface PrintedOnLine {
  dates: string[];
  figures: number[];
}

/** One statement line, read and checked, before it meets the ledger. */
export interface StatementRow {
  /** 1-based line (text), row (table) or page (scan) the person can find in the file. */
  source: number;
  date: string;
  /** The narration as the statement prints it. */
  description: string;
  /** The counterparty, cleaned of gateway and reference noise, or null. */
  payee: string | null;
  /** Signed minor units at the account currency's scale; negative is money out. */
  amountCents: number;
  balanceCents: number | null;
  reference: string | null;
  /** False for a row read from a page image: no extracted text could confirm it. */
  verified: boolean;
  /** The dates and money figures its cited line prints, sorted, so a second read of the file gets the same identity; null for a scan. */
  printed: PrintedOnLine | null;
}

export const REFUSAL_REASONS = [
  "date_unreadable",
  "amount_unreadable",
  "line_not_in_text",
  "amount_not_in_text",
  "balance_not_in_text",
  "date_not_in_text",
  "sign_conflicts_with_balance",
  "sign_conflicts_with_marker",
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/** A line the server would not turn into a row, with the text it read there. */
export interface RefusedLine {
  source: number;
  text: string;
  reason: RefusalReason;
}

export interface ReadRows {
  rows: StatementRow[];
  refused: RefusedLine[];
  /** Balances the statement prints as its own summary, when it has one. */
  openingBalanceCents: number | null;
  closingBalanceCents: number | null;
}
