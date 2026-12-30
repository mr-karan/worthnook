import { ChartNoAxesCombined, Target, CalendarClock, History, Landmark, LayoutDashboard, Settings, Wallet, WalletCards, type LucideIcon } from "lucide-react";

import type { Account } from "@/lib/types";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

export const PRIMARY_NAV: NavItem[] = [
  { to: "/overview", label: "Overview", icon: LayoutDashboard },
  { to: "/budget", label: "Plan", icon: Wallet },
  { to: "/transactions", label: "Activity", icon: Landmark },
  { to: "/bills", label: "Bills", icon: CalendarClock },
  { to: "/accounts", label: "Accounts", icon: WalletCards },
];

export const OUTLOOK_NAV: NavItem[] = [
  { to: "/goals", label: "Goals", icon: Target },
  { to: "/reports", label: "Reports", icon: ChartNoAxesCombined },
  { to: "/history", label: "History", icon: History },
];

export const SETTINGS_NAV: NavItem = { to: "/settings", label: "Settings", icon: Settings };

export type AccountNavGroupKey = "cash" | "credit";

export interface AccountNavGroup {
  key: AccountNavGroupKey;
  label: string;
  accounts: Account[];
  totalCents: number;
}

const ACCOUNT_GROUP_LABEL: Record<AccountNavGroupKey, string> = { cash: "Bank and cash", credit: "Credit" };

/** A negative card balance is money owed, its normal state, so it reads as owed rather than in red. */
export function balanceIsOwed(kind: string): boolean {
  return kind === "credit_card";
}

/** One household currency, so balances of a group add up. */
export function groupAccountsForNav(accounts: Account[]): AccountNavGroup[] {
  return (["cash", "credit"] as const).flatMap((key) => {
    const grouped = accounts
      .filter((account) => !account.archived && (account.kind === "credit_card") === (key === "credit"))
      .sort((left, right) => left.sortOrder - right.sortOrder);
    if (grouped.length === 0) return [];
    return [{ key, label: ACCOUNT_GROUP_LABEL[key], accounts: grouped, totalCents: grouped.reduce((sum, account) => sum + account.balanceCents, 0) }];
  });
}

export function accountGroupStorageKey(key: AccountNavGroupKey): string {
  return `worthnook_nav_accounts_${key}`;
}

export function accountRegisterUrl(accountId: string): string {
  return `/transactions?accounts=${encodeURIComponent(accountId)}&range=year`;
}

export function selectedAccountId(pathname: string, search: string): string | null {
  if (pathname !== "/transactions") return null;
  const accounts = new Set(new URLSearchParams(search).getAll("accounts")
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean));
  return accounts.size === 1 ? accounts.values().next().value ?? null : null;
}

/** Activity scoped to one account belongs to that account in the rail, not to Activity. */
export function isNavItemActive(item: NavItem, pathname: string, accountId: string | null): boolean {
  if (item.to === "/transactions") return pathname === item.to && accountId === null;
  return pathname === item.to;
}
