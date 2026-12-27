import type { AccountKind } from "@/lib/types";

export type CsvEncoding = "utf-8" | "windows-1252";
export type CsvDelimiter = "," | ";" | "\t" | "|";
export type CsvDateOrder = "YMD" | "DMY" | "MDY";
export type CsvDecimal = "." | ",";
export type CsvGrouping = "" | "," | "." | " " | "'" | "\u00a0" | "\u202f";

export type RefusedCode =
  | "bad_row"
  | "unclosed_quote"
  | "bad_header"
  | "no_rows"
  | "account_needed"
  | "account_exists"
  | "balance_mode_needed"
  | "balance_mismatch"
  | "inflow_needs_category"
  | "inflow_category_kind"
  | "invalid_category"
  | "possible_transfer"
  | "transfer_notes_too_long"
  | "transfer_missing_pair"
  | "invalid_transfer_pair";

export interface CsvColumnMapping {
  date: number;
  amount?: number;
  out?: number;
  in?: number;
  account?: number;
  fixedAccount?: string;
  payee?: number;
  category?: number;
  note?: number;
  cleared?: number;
  currency?: number;
  transferAccount?: number;
}

export interface CsvOptionsPayload {
  encoding: CsvEncoding;
  delimiter: CsvDelimiter;
  headerRow: number;
  columns?: CsvColumnMapping;
  dateOrder: CsvDateOrder;
  decimal: CsvDecimal;
  grouping: CsvGrouping;
  flipSign: boolean;
  currency: string;
}

export type AccountChoicePayload =
  | { name: string; action: "skip" }
  | { name: string; action: "new"; kind: AccountKind; openingBalanceCents: number; balanceCents?: number }
  | { name: string; action: "add"; accountId: string; balance?: "keep" | "add" };

export interface CategoryChoicePayload {
  name: string;
  categoryId?: string;
  income?: boolean;
}

export interface InflowChoicePayload {
  row: number;
  category?: string;
  categoryId?: string;
  kind: "income" | "refund";
}

export interface ImportChoicesPayload {
  csv: CsvOptionsPayload;
  accounts: AccountChoicePayload[];
  categories: CategoryChoicePayload[];
  inflows: InflowChoicePayload[];
  keepDuplicates: number[];
  restoreDeleted: number[];
  pairs: [number, number][];
  ordinary: number[];
  leaveOut: number[];
}

export interface ImportEntry {
  row: number;
  account: string;
  date: string;
  amountCents: number;
  cleared: boolean;
  payeeName: string | null;
  notes: string | null;
  category: string | null;
  transferAccount: string | null;
}

export interface PendingEntry extends ImportEntry {
  id: string;
  accountId: string;
}

export interface RefusedIssue {
  row: number;
  code: RefusedCode;
  reason: string;
  entry?: ImportEntry;
  text?: string;
}

export interface SkippedIssue {
  row: number;
  reason: string;
}

export interface AccountBalancePreview {
  id: string;
  name: string;
  kind: AccountKind;
  beforeCents: number;
  afterCents: number;
  oldOpeningBalanceCents: number;
  openingBalanceCents: number;
  clearedBalanceCents: number;
  addedCents: number;
}

export interface ImportPreviewReport {
  accounts: AccountBalancePreview[];
  refused: RefusedIssue[];
  skipped: SkippedIssue[];
  deleted: PendingEntry[];
  likelyDuplicates: {
    count: number;
    totalCents: number;
    rows: (PendingEntry & { matchId: string })[];
  };
  count: number;
  alreadyImported: number;
  moneyInCents: number;
  moneyOutCents: number;
  transfers: number;
  columns: { name: string; samples: string[] }[];
  total: number;
  samples: ImportEntry[];
  sourceAccounts: string[];
  sourceCategories: string[];
  fingerprint: string | null;
}

export interface ImportSavedResult {
  changeId: number | null;
  count: number;
  backupAt: number;
}
