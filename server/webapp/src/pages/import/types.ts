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
  categoryGroup?: number;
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
  | { name: string; action: "new"; kind: AccountKind; openingBalanceCents?: number; balanceCents?: number }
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

/** A CSV needs to be told how it is written. An Actual export only says which currency the person expects. */
export type ImportChoicesPayload = ImportDecisions & ({ csv: CsvOptionsPayload; startingBalances: boolean } | { currency: string });

export interface ImportDecisions {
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
  /** What of that becomes the starting balance if today's balance is kept. */
  startingCents: number;
}

/** The file's "Starting Balance" rows: how many are new, and which became an account's starting balance. */
export interface StartingBalances {
  found: number;
  taken: { row: number; account: string; date: string; amountCents: number }[];
  kept: { row: number; account: string; amountCents: number; reason: string }[];
}

/** A category with money both in and out. `income` is the likelier answer, or null when it isn't clear. */
export interface MixedCategory {
  name: string;
  inCount: number;
  inCents: number;
  outCount: number;
  outCents: number;
  income: boolean | null;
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
  columns?: { name: string; samples: string[] }[];
  total: number;
  samples: ImportEntry[];
  sourceAccounts: string[];
  sourceCategories: string[];
  mixedCategories: MixedCategory[];
  startingBalances: StartingBalances;
  /** For a CSV with a group column, the group and the name behind each of `sourceCategories`. */
  categoryGroups: Record<string, { group: string; name: string }>;
  fingerprint: string | null;
  /** Only for an Actual export. */
  fileAccounts?: { name: string; closed: boolean; openingBalanceCents: number; count: number; balanceCents: number }[];
  incomeCategories?: string[];
  offBudget?: { name: string; count: number }[];
  schedules?: number;
  rules?: number;
  withoutPlan?: "tracking" | "none" | "ledger_in_use" | "month_start" | null;
  comparison?: PlanComparison | null;
  /** The month that gets a planned amount of 0 the file does not have, if that changes a figure. */
  addedMonth?: string | null;
}

/** Ready to Assign in both apps for one month. The causes add up to the difference. */
export interface PlanComparison {
  month: string;
  readyCents: number;
  actualReadyCents: number;
  cardDebtCents: number;
  categoriesCents: number;
  withoutCategoryCents: number;
  heldCents: number;
  laterMonthsCents: number;
  leftOutCents: number;
  unexplainedCents: number;
  categories: { name: string; actualCents: number; cents: number }[];
}

export interface ImportSavedResult {
  changeId: number | null;
  count: number;
  backupAt: number;
}
