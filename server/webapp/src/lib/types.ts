// Typed contracts for the server /api/v1/* routes. Money is integer minor units;
// dates are "YYYY-MM-DD"; timestamps are epoch-ms integers; ids are UUID text.

export interface Account {
  id: string;
  name: string;
  kind: string;
  openingBalanceCents: number;
  /** Latest balance explicitly confirmed against bank or card evidence. */
  reconciledBalanceCents: number | null;
  reconciledAt: number | null;
  /** Opening balance plus all top-level activity, including transfer legs. In the account's own currency. */
  balanceCents: number;
  /** Opening balance plus the cleared rows. Cleared + uncleared = balanceCents. */
  clearedBalanceCents: number;
  /** The rows the bank has not cleared yet. */
  unclearedBalanceCents: number;
  /** The account currency. The plan currency unless the account holds another. */
  currencyCode: string;
  /** The same balance in the plan currency: the only balance that may be added across accounts. */
  balancePlanCents: number;
  onBudget: boolean;
  archived: boolean;
  sortOrder: number;
  /** A user id. NULL means the household shares the account. */
  ownerUserId: string | null;
  /** Credit card billing days, 1..31; a day past the month's end means its last day. */
  statementDay: number | null;
  paymentDueDay: number | null;
}
export interface AccountsResponse {
  accounts: Account[];
}

export interface Category {
  id: string;
  name: string;
  groupId: string | null;
  /** Display order within its group; the server sorts purely by this. */
  sortOrder: number;
}
export interface CategoriesResponse {
  categories: Category[];
}

export interface CategoryGroup {
  id: string;
  name: string;
  /** Display order of the group within the plan. */
  sortOrder: number;
}
export interface CategoryGroupsResponse {
  groups: CategoryGroup[];
}

/** A distinct payee name the ledger's transactions write. Payees are names, not entities. */
export interface Payee {
  name: string;
  useCount: number;
}
export interface PayeesResponse {
  /** The most used names, at most the server's default page of 500. */
  payees: Payee[];
  truncated: boolean;
}

/** Who produced a transaction row. The server's TRANSACTION_ORIGINS. */
export type TransactionOrigin = "manual" | "sms" | "statement" | "mcp" | "transfer" | "reconcile" | "recurrence";

export interface Transaction {
  id: string;
  date: string;
  /** Best-known occurrence instant; SMS rows use the original received time. */
  occurredAt: number | null;
  payeeName: string | null;
  amountCents: number;
  notes: string | null;
  accountId: string;
  categoryId: string | null;
  /** Server provenance; `reconcile` rows are balance checkpoints, not spending. */
  origin?: TransactionOrigin;
  // A transfer is two txns sharing transferGroupId; each leg's transferAccountId
  // names the other account. categoryId is null on both.
  transferGroupId?: string | null;
  transferAccountId?: string | null;
  /** Bank/import evidence has cleared this row; reconciled rows are also cleared. */
  cleared?: boolean;
  // Set when an account reconcile confirmed this cleared row; reconciled rows are frozen server-side.
  reconciled?: boolean;
  /** The stable id the producer knows this row by (SMS stableSmsId, statement
   * line hash, CSV FITID). Null when typed. Unique per account, so both legs of a
   * transfer may share it. */
  originRef?: string | null;
  /** Attached tags, joined after pagination. */
  tags?: TransactionTag[];
  /** Fields an edit may change, set by the server: a reconciled row keeps
   * annotations editable, a transfer leg freezes account and category, a leg
   * whose other side is reconciled takes no edit. */
  editableFields?: string[];
  // Booking annotations: they never restate what it cost.
  /** PNR, booking id or confirmation number. Searchable. */
  bookingReference?: string | null;
  /** Key of the source document this was read from, a reference not a URL. */
  documentReference?: string | null;
  /** Loyalty points redeemed. A count of points, not money at any rate. */
  rewardPointsUsed?: number | null;
  /** Annotation: the price the merchant showed abroad, unsigned minor units of originalCurrency. Never added to a total. */
  originalAmountCents?: number | null;
  originalCurrency?: string | null;
  /** The amount in the plan currency, which every total counts. */
  planAmountCents?: number;
  createdAt?: number;
  updatedAt?: number;
}

export interface TransactionTag {
  id: string;
  name: string;
  color: number | null;
}
export interface BalanceUpdateResult {
  previousCents: number;
  diffCents: number;
  adjustmentId: string | null;
}

export interface ReconcileResult {
  clearedCents: number;
  diffCents: number;
  locked: boolean;
  adjustmentId: string | null;
  reconciledCount: number;
}

export interface User {
  id: string;
  name: string;
  /** Null for an imported user who has no login yet. */
  username: string;
}
export interface UsersResponse {
  users: User[];
  /** Canonical household currency metadata used by integer-money writers. */
  currencyCode?: string;
  minorDigits?: number;
  /** Every currency the ledger holds, plan currency first, with its frozen decimal scale. */
  currencies?: Array<{ code: string; minorDigits: number }>;
  /** IANA name of the household clock; dates and times of day read on it. */
  timezone?: string;
  /** Draft AI endpoints are available only when the server has a model key. */
  aiEnabled?: boolean;
}
