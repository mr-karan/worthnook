import {
  CalendarClock,
  ChartNoAxesCombined,
  Goal,
  Landmark,
  LayoutDashboard,
  Settings,
  SlidersHorizontal,
  Wallet,
  WalletCards,
  type LucideIcon,
} from "lucide-react";

import type { Account } from "@/lib/types";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  keywords?: string[];
}

export const PRIMARY_NAV: NavItem[] = [
  { to: "/overview", label: "Overview", icon: LayoutDashboard, keywords: ["Summary"] },
  { to: "/transactions", label: "Activity", icon: Landmark },
  { to: "/budget", label: "Plan", icon: Wallet },
];

export const ACCOUNTS_NAV: NavItem = {
  to: "/accounts",
  label: "Accounts",
  icon: WalletCards,
};

export const SETTINGS_NAV: NavItem = {
  to: "/settings",
  label: "Settings",
  icon: Settings,
};

export const OVERVIEW_NAV: NavItem[] = [
  { to: "/overview", label: "Summary", icon: LayoutDashboard },
  { to: "/insights", label: "Insights", icon: ChartNoAxesCombined, keywords: ["Reports", "Net worth", "Age of Money"] },
  { to: "/bills", label: "Bills and payees", icon: CalendarClock, keywords: ["Card billing cycles", "Recurring", "Payees"] },
];

export const PLAN_NAV: NavItem[] = [
  { to: "/budget", label: "Plan", icon: Wallet },
  { to: "/goals", label: "Goals", icon: Goal, keywords: ["Savings", "Sinking funds", "Sweep"] },
];

export const RULES_NAV: NavItem = {
  to: "/rules",
  label: "Rules",
  icon: SlidersHorizontal,
  keywords: ["Categories", "Payees"],
};

export const ASSET_NAV: NavItem[] = [ACCOUNTS_NAV, RULES_NAV];

export const ALL_NAV = [
  ...PRIMARY_NAV,
  ...OVERVIEW_NAV,
  ...PLAN_NAV,
  ...ASSET_NAV,
  SETTINGS_NAV,
].filter((item, index, items) => items.findIndex((candidate) => candidate.to === item.to) === index);

export type AccountNavGroupKey = "cash" | "credit" | "loans" | "tracking";

export interface AccountNavGroup {
  key: AccountNavGroupKey;
  label: string;
  accounts: Account[];
  totalCents: number;
}

const ACCOUNT_GROUP_ORDER: AccountNavGroupKey[] = ["cash", "credit", "loans", "tracking"];
const ACCOUNT_GROUP_LABEL: Record<AccountNavGroupKey, string> = {
  cash: "Bank and cash",
  credit: "Credit",
  loans: "Loans",
  tracking: "Tracking",
};

/** Tracking kinds (the server's `TRACKING_KINDS`) take a balance update, not a reconcile. */
export function isTrackingKind(kind: string): boolean {
  return kind === "asset" || kind === "liability";
}

/** A negative balance here is money owed, its normal state, so it reads as owed rather than in red. */
export function balanceIsOwed(kind: string): boolean {
  return kind === "credit_card" || kind === "liability";
}

function accountNavGroup(kind: string): AccountNavGroupKey {
  if (kind === "credit_card") return "credit";
  if (kind === "loan") return "loans";
  if (isTrackingKind(kind)) return "tracking";
  return "cash";
}

export function groupAccountsForNav(accounts: Account[]): AccountNavGroup[] {
  const buckets = new Map<AccountNavGroupKey, Account[]>();
  for (const account of accounts) {
    if (account.archived) continue;
    const key = accountNavGroup(account.kind);
    const bucket = buckets.get(key) ?? [];
    bucket.push(account);
    buckets.set(key, bucket);
  }

  return ACCOUNT_GROUP_ORDER.flatMap((key) => {
    const grouped = buckets.get(key);
    if (!grouped?.length) return [];
    const sorted = [...grouped].sort((left, right) => left.sortOrder - right.sortOrder);
    return [{
      key,
      label: ACCOUNT_GROUP_LABEL[key],
      accounts: sorted,
      totalCents: sorted.reduce((sum, account) => sum + account.balancePlanCents, 0),
    }];
  });
}

export function accountGroupStorageKey(key: AccountNavGroupKey): string {
  return `worthnook_nav_accounts_${key}`;
}

export function accountRegisterUrl(accountId: string, range: "year" | "all" = "year"): string {
  return `/transactions?accounts=${encodeURIComponent(accountId)}&range=${range}`;
}

export function selectedAccountId(pathname: string, search: string): string | null {
  if (pathname !== "/transactions") return null;
  const accounts = new Set(new URLSearchParams(search).getAll("accounts")
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean));
  return accounts.size === 1 ? accounts.values().next().value ?? null : null;
}
