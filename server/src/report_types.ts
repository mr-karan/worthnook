// Wire types shared by the server and web app. Monetary values are signed minor units.
export interface SpendingRoom {
  through: string;
  payday: string | null;
  days: number;
  availableCents: number;
  dailyCents: number;
  everydayCents: number;
  shortfallCents: number;
  accounts: { name: string; lowCents: number }[];
}

export interface Goal {
  categoryId: string;
  name: string;
  dueDate: string;
  starts: string;
  targetCents: number;
  availableCents: number;
  countedCents: number | null;
  coveredCents: number;
  gapCents: number;
  monthlyCents: number;
  requiredCents: number | null;
  completion: string | null;
  history: { month: string; startDate: string; endDate: string; assignedCents: number; spendingCents: number }[];
}

export interface Forecast {
  today: string;
  openingCents: number;
  hasIncome: boolean;
  paths: {
    kind: "current" | "extra" | "adjusted";
    lowCents: number;
    lowDate: string;
    differenceCents: number;
    points: { date: string; balanceCents: number }[];
  }[];
}

export interface MonthReview {
  month: string;
  startDate: string;
  endDate: string;
  incomeCents: number;
  investingCents: number;
  spendingCents: number;
  refundsCents: number;
  netCents: number;
  goalAssignments: { categoryId: string; name: string; assignedCents: number }[];
  previous: { startDate: string; endDate: string } | null;
  categories: { categoryId: string | null; name: string; spendingCents: number; deltaCents: number | null }[];
  payees: { payeeName: string | null; spendingCents: number }[];
  history: { month: string; startDate: string; endDate: string; incomeCents: number; investingCents: number; spendingCents: number }[];
}

export interface SuggestedBill {
  payeeName: string;
  amountCents: number;
  accountId: string;
  categoryId: string | null;
  firstDate: string;
  nextDueDate: string;
}

export interface RecurringMonth {
  month: string;
  actualCents: number;
  committedCents: number;
}

export type RecurringFlag =
  | { kind: "price_change"; recurrenceId: string; payeeName: string | null; expectedCents: number;
    annualChangeCents: number; latestCents: number; latestDate: string }
  | { kind: "stale"; recurrenceId: string; payeeName: string | null; expectedSince: string;
    lastSeenDate: string | null };

