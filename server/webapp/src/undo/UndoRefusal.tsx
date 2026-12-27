import { useState } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { fmtExact } from "@/lib/money";
import type { Bootstrap } from "@/lib/types";
import { formatPeriodDate } from "@/pages/overview/periodDates";

export interface UndoBlocker {
  table: string;
  id: string;
  month?: string | null;
  /** Gone since, so there is nothing to open. */
  deleted?: boolean;
  /** An entry's date, payee and amount. */
  about?: string;
}

export interface UndoBlockerLink {
  key: string;
  label: string;
  to: string | null;
}

export interface ParsedUndoRefusal {
  summary: string;
  links: UndoBlockerLink[];
}

const LABELS: Record<string, [string, string]> = {
  transactions: ["entry", "entries"],
  recurrences: ["bill", "bills"],
  accounts: ["account", "accounts"],
  categories: ["category", "categories"],
  category_groups: ["group", "groups"],
  budgets: ["plan amount", "plan amounts"],
  category_targets: ["target", "targets"],
  saved_reports: ["report", "reports"],
  payee_categories: ["remembered payee", "remembered payees"],
};

const listFormat = new Intl.ListFormat("en");

function parseCounts(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isInteger(value) && value > 0) result[key] = value;
  }
  return Object.keys(result).length > 0 ? result : null;
}

function parseBlockers(raw: unknown): UndoBlocker[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): UndoBlocker[] => {
    if (!item || typeof item !== "object") return [];
    const { table, id, month, deleted, date, payeeName, amountCents } = item as Record<string, unknown>;
    if (typeof table !== "string" || typeof id !== "string") return [];
    return [{ table, id, month: typeof month === "string" ? month : null, deleted: deleted === true,
      about: typeof date === "string" && typeof amountCents === "number"
        ? `${formatPeriodDate(date)} · ${typeof payeeName === "string" && payeeName ? payeeName : "No payee"} · ${fmtExact(amountCents)}` : undefined }];
  });
}

function billName(bootstrap: Bootstrap | undefined, id: string): string | undefined {
  if (!bootstrap) return undefined;
  const all = [
    ...bootstrap.bills.dueSoon.map(d => d.bill),
    ...bootstrap.bills.upcoming.map(d => d.bill),
    ...bootstrap.bills.paidThisMonth.map(p => p.bill),
    ...bootstrap.bills.otherBills,
  ];
  return all.find(bill => bill.id === id)?.name;
}

function blockerLink(blocker: UndoBlocker, indexInTable: number, countInTable: number, bootstrap?: Bootstrap): UndoBlockerLink {
  const suffix = countInTable > 1 ? ` ${indexInTable + 1}` : "";
  const category = bootstrap?.categories.find(c => c.id === blocker.id)?.name;
  switch (blocker.table) {
    case "transactions": {
      const txn = bootstrap?.recentTransactions.find(t => t.id === blocker.id);
      return {
        key: `transactions:${blocker.id}`,
        label: blocker.about ?? (txn?.payeeName || `Entry${suffix}`),
        to: `/transactions?transaction=${encodeURIComponent(blocker.id)}&range=all`,
      };
    }
    case "recurrences": {
      const name = billName(bootstrap, blocker.id);
      return {
        key: name ? `recurrences:${blocker.id}` : "recurrences:all",
        label: name ?? (countInTable > 1 ? "Bills" : "Bill"),
        to: "/bills",
      };
    }
    case "accounts": {
      const name = bootstrap?.accounts.find(a => a.id === blocker.id)?.name;
      return {
        key: name ? `accounts:${blocker.id}` : "accounts:all",
        label: name ?? (countInTable > 1 ? "Accounts" : "Account"),
        to: "/accounts",
      };
    }
    case "categories":
      return {
        key: `categories:${blocker.id}`,
        label: category ?? `Category${suffix}`,
        to: `/budget?category=${encodeURIComponent(blocker.id)}`,
      };
    case "category_groups": {
      const group = bootstrap?.categoryGroups.find(g => g.id === blocker.id)?.name;
      return {
        key: group ? `category_groups:${blocker.id}` : "category_groups:all",
        label: group ?? "Plan",
        to: "/budget",
      };
    }
    case "budgets": {
      const params = new URLSearchParams();
      if (blocker.month) params.set("month", blocker.month);
      params.set("category", blocker.id);
      return {
        key: `budgets:${blocker.id}:${blocker.month ?? ""}`,
        label: `${category ?? "Plan amount"}${blocker.month ? ` (${blocker.month})` : ""}`,
        to: `/budget?${params.toString()}`,
      };
    }
    case "category_targets": {
      const params = new URLSearchParams();
      if (blocker.month) params.set("month", blocker.month);
      params.set("category", blocker.id);
      return {
        key: `category_targets:${blocker.id}:${blocker.month ?? ""}`,
        label: `${category ? `${category} target` : "Target"}${blocker.month ? ` (${blocker.month})` : ""}`,
        to: `/budget?${params.toString()}`,
      };
    }
    case "saved_reports":
      return {
        key: `saved_reports:${blocker.id}`,
        label: `Report${suffix}`,
        to: `/reports?view=saved&id=${encodeURIComponent(blocker.id)}`,
      };
    case "payee_categories":
      return {
        key: `payee_categories:${blocker.id}`,
        label: blocker.id || `Payee${suffix}`,
        to: `/transactions?range=all&payee=${encodeURIComponent(blocker.id)}`,
      };
    default:
      return { key: `${blocker.table}:${blocker.id}`, label: `Item${suffix}`, to: "/overview" };
  }
}

export function parseUndoRefusal(error: unknown, bootstrap?: Bootstrap): ParsedUndoRefusal | null {
  if (!(error instanceof ApiError) || !error.details) return null;
  const counts = parseCounts(error.details.counts);
  const blockers = parseBlockers(error.details.blockers);
  if (!counts && blockers.length === 0) return null;

  const what = counts
    ? listFormat.format(Object.entries(counts).map(([table, n]) => {
        const [one, many] = LABELS[table] ?? ["item", "items"];
        return `${n} ${n === 1 ? one : many}`;
      }))
    : "";
  const code = typeof error.details.code === "string" ? error.details.code : "";
  const gone = blockers.filter(b => b.deleted).length;
  const did = !gone ? "changed" : gone === blockers.length ? "deleted" : "changed or deleted";
  const summary = what
    ? code === "projection_invalid"
      ? `${what} added since use accounts or categories from this change. Undo those changes first.`
      : `Someone ${did} ${what} since then. Undo those changes first.`
    : error.message;

  const totals = new Map<string, number>();
  for (const b of blockers) totals.set(b.table, (totals.get(b.table) ?? 0) + 1);
  const seenInTable = new Map<string, number>();
  const deduped = new Map<string, UndoBlockerLink>();
  for (const b of blockers) {
    const idx = seenInTable.get(b.table) ?? 0;
    seenInTable.set(b.table, idx + 1);
    let link = blockerLink(b, idx, totals.get(b.table) ?? 1, bootstrap);
    if (b.deleted) link = { key: `${b.table}:${b.id}`, label: `${link.label} (deleted)`, to: null };
    if (!deduped.has(link.key)) deduped.set(link.key, link);
  }
  return { summary, links: [...deduped.values()] };
}

/** Resolves an in-app route for plain anchors outside RouterProvider (such as toasts). */
export function appHref(to: string): string {
  return typeof window !== "undefined" && window.location.pathname.startsWith("/app") ? `/app${to}` : to;
}

const PREVIEW_LIMIT = 5;

export function UndoRefusalLinks({ refusal, inRouter = true, max = PREVIEW_LIMIT }: {
  refusal: ParsedUndoRefusal;
  inRouter?: boolean;
  max?: number;
}) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? refusal.links : refusal.links.slice(0, max);
  const remaining = refusal.links.length - visible.length;
  if (refusal.links.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {visible.map(link => link.to === null ? <span key={link.key} className="wrap-anywhere">{link.label}</span> : inRouter ? (
        <Link key={link.key} to={link.to} className="focus-ring rounded-sm font-medium wrap-anywhere tabular-nums underline underline-offset-3 hover:text-foreground">
          {link.label}
        </Link>
      ) : (
        <a key={link.key} href={appHref(link.to)} className="focus-ring rounded-sm font-medium wrap-anywhere tabular-nums underline underline-offset-3 hover:text-foreground">
          {link.label}
        </a>
      ))}
      {remaining > 0 && inRouter && (
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setShowAll(true)}>
          Show all {refusal.links.length}
        </Button>
      )}
      {remaining > 0 && !inRouter && <span className="text-muted-foreground">+{remaining} more</span>}
    </span>
  );
}
