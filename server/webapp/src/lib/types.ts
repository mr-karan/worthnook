// The server's response shapes. Money is integer minor units, dates YYYY-MM-DD, timestamps epoch ms.

export type AccountKind = "checking" | "savings" | "credit_card" | "cash";

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  last4: string | null;
  openingBalanceCents: number;
  /** Credit card billing days, 1..31; a day past the month's end means its last day. */
  statementDay: number | null;
  paymentDueDay: number | null;
  archived: boolean;
  sortOrder: number;
  createdAt: number;
  balanceCents: number;
  clearedBalanceCents: number;
  unclearedBalanceCents: number;
  /** The balance once the `futureCount` entries dated after today have happened. */
  upcomingBalanceCents: number;
  futureCount: number;
  entryCount: number;
}

export interface CategoryGroup {
  id: string;
  name: string;
  isIncome: boolean;
  isInvesting: boolean;
  sortOrder: number;
}

export interface Category {
  id: string;
  groupId: string;
  name: string;
  color: number | null;
  icon: string | null;
  hidden: boolean;
  sortOrder: number;
}

/** `transfer` is a synthetic transfer leg, `recurrence` a booked bill. */
export type TransactionOrigin = "manual" | "transfer" | "recurrence";

export interface Transaction {
  id: string;
  accountId: string;
  categoryId: string | null;
  payeeName: string | null;
  amountCents: number;
  date: string;
  occurredAt: number | null;
  notes: string | null;
  cleared: boolean;
  origin: TransactionOrigin;
  /** A transfer is two legs sharing transferGroupId; each transferAccountId names the other account. */
  transferAccountId: string | null;
  transferGroupId: string | null;
  recurrenceId: string | null;
  tags: string[];
  /** When a balance check last counted it, or null. */
  reconciledAt?: number | null;
  /** The person who logged it, or null when the server does not know. Search and detail replies also carry their name. */
  createdByUserId?: string | null;
  createdByName?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Payee {
  name: string;
  useCount: number;
}

export interface Owner {
  username: string;
  name: string;
}

export interface HouseholdUser extends Owner {
  id: string;
  role: "owner" | "member";
}

export interface LedgerSettings {
  currencyCode: string;
  minorDigits: number;
  salaryDay: number;
  timezone: string;
}

export interface AuthStatus extends LedgerSettings {
  setupRequired: boolean;
  loggedIn: boolean;
  /** Signed out: whether anyone here has a passkey. Signed in: whether this person does. */
  hasPasskeys?: boolean;
  owner?: Owner;
  user?: HouseholdUser;
  authenticated?: boolean;
  recoverySession?: boolean;
  hasPassword?: boolean;
  currencyLocked: boolean;
  aiEnabled: boolean;
  demo?: { username: string; password: string };
}

// Plan

export type TargetBehavior = "set_aside" | "refill";

/** Applies from `startMonth` through `endMonth`. Other months ignore it, so their `targetProgress` is null. */
export type CategoryTarget = { startMonth?: string; endMonth?: string } & (
  | { kind: "monthly"; behavior: TargetBehavior; amountCents: number; dueDay: number | null }
  | { kind: "weekly"; behavior: TargetBehavior; amountCents: number; weekday: number }
  | { kind: "by_date"; countPurchases?: boolean; amountCents: number; dueDate: string; repeatMonths: number | null });

export interface TargetProgress {
  neededCents: number;
  toGoCents: number;
  dueDate: string | null;
  expired: boolean;
}

/** Server-derived; `overspent_card` is card debt only, so it does not come out of Ready to Assign. */
export type CategoryStatus = "overspent" | "overspent_card" | "underfunded" | "funded" | "empty";

export interface BudgetCategoryPlan {
  categoryId: string;
  categoryName: string;
  assignedCents: number;
  activityCents: number;
  availableCents: number;
  spendingCents: number;
  monthLeftCents: number;
  upcomingCents: number;
  isCreditCardPayment: boolean;
  hidden?: true;
  /** Hidden, and with nothing in this month that needs a look, so lists leave it out. */
  tucked?: true;
  cashOverspentCents: number;
  creditOverspentCents: number;
  /** The target for this month, or the next one to start. */
  target: CategoryTarget | null;
  /** Targets that follow it, earliest first. */
  laterTargets?: CategoryTarget[];
  targetProgress: TargetProgress | null;
  status: CategoryStatus;
  spend: { budgetCents: number; percent: number | null; state: "none" | "under" | "met" | "over" };
}

export interface BudgetTotals {
  assignedCents: number;
  activityCents: number;
  spendingCents: number;
  monthLeftCents: number;
  availableCents: number;
}

export interface BudgetGroupPlan {
  groupId: string;
  groupName: string;
  categories: BudgetCategoryPlan[];
  totals: BudgetTotals;
}

export interface BudgetPlan {
  month: string;
  period: { startDate: string; endDate: string; elapsedDays: number; totalDays: number };
  readyToAssign: number;
  readyToAssignParts: { cashCents: number; availableCents: number; creditOverspentCents: number; laterAssignedCents: number };
  groups: BudgetGroupPlan[];
  totals: BudgetTotals;
  targetsNeededCents: number;
  underfundedCents: number;
}

export type AutoAssignStrategy =
  | "underfunded"
  | "assigned_last_month"
  | "spent_last_month"
  | "average_assigned"
  | "average_spent"
  | "reset_available"
  | "reset_assigned";

// Bills

export type BillCadence = "once" | "weekly" | "biweekly" | "monthly" | "quarterly" | "semiannual" | "yearly";

export interface Bill {
  id: string;
  name: string;
  payeeName: string | null;
  accountId: string;
  categoryId: string | null;
  /** Signed like a transaction: a bill is negative. */
  amountCents: number;
  cadence: BillCadence;
  nextDueDate: string;
  /** No payment falls due after this date. */
  endDate: string | null;
  anchorDay: number | null;
  autopay: boolean;
  remindDaysBefore: number;
  active: boolean;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
  accountName: string;
  categoryName: string | null;
}

export type OtherBill = Bill & { ended: boolean };

export interface DueBill {
  bill: Bill;
  dueDate: string;
  /** Negative when overdue. */
  daysUntilDue: number;
  canMarkPaid: boolean;
  paymentOptions?: Pick<Transaction, "id" | "date" | "amountCents">[];
  status: "overdue" | "due_soon" | "upcoming";
  /** A non-negative magnitude. */
  amountCents: number;
  envelopeAvailableCents: number | null;
  categoryName: string | null;
  accountName: string;
  covered: boolean;
  shortCents: number;
}

export interface PaidBill {
  bill: Bill;
  transactionId: string;
  paidDate: string;
  paidAmountCents: number;
  matchedBy: "linked" | "payee";
  accountName: string;
  categoryName: string | null;
}

export interface BillReminder {
  id: string;
  kind: "bill" | "card";
  sourceId: string;
  title: string;
  dueDate: string;
  remindDate: string;
  amountCents: number;
  covered: boolean;
  shortCents: number;
  categoryName: string | null;
}

export interface BillsSummary {
  month: string;
  today: string;
  period: { startDate: string; endDate: string };
  totals: { committedCents: number; unpaidCents: number; paidCents: number; overdueCents: number; dueSoonCents: number; upcomingCents: number };
  dueSoon: DueBill[];
  upcoming: DueBill[];
  paidThisMonth: PaidBill[];
  /** `ended`: every payment is made or skipped, as opposed to paused. */
  otherBills: OtherBill[];
  reminders: BillReminder[];
}

export interface Bootstrap {
  settings: LedgerSettings & { aiEnabled: boolean };
  owner: (Owner & { id: string }) | null;
  today: string;
  month: string;
  period: BudgetPlan["period"];
  /** Open accounts only. */
  accounts: Account[];
  /** The card account each payment category pays, by category ID. */
  cardCategories: Record<string, string>;
  categoryGroups: CategoryGroup[];
  /** Visible categories only. */
  categories: Category[];
  /** For the names of past entries. Missing from a copy kept on the device by an older version. */
  hiddenCategories?: Category[];
  budget: BudgetPlan;
  bills: BillsSummary;
  recentTransactions: Transaction[];
}
