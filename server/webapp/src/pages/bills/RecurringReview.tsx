import { useState } from "react";
import { Link } from "react-router";
import type { SuggestedBill, useReport } from "@/api/reports";
import { Button } from "@/components/ui/button";
import { fmtCents, moneyColumn } from "@/lib/money";
import type { Bill, BillsSummary } from "@/lib/types";
import { formatPeriodDate } from "../overview/periodDates";

const IGNORED = "worthnook_ignored_charges";
const chargeKey = (charge: SuggestedBill) => `${charge.accountId}:${charge.payeeName}`;

/** Charges someone said are not bills stay hidden on this device. */
export function useIgnoredCharges(charges: SuggestedBill[] = []) {
  const [ignored, setIgnored] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(window.localStorage.getItem(IGNORED) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  return {
    shown: charges.filter(charge => !ignored.includes(chargeKey(charge))),
    ignore: (charge: SuggestedBill) => {
      const next = [...ignored, chargeKey(charge)];
      setIgnored(next);
      try {
        window.localStorage.setItem(IGNORED, JSON.stringify(next));
      } catch { /* Hidden until the page reloads when browser storage is unavailable. */ }
    },
  };
}

export function RecurringReview({ bills, query, suggestions, open, onOpenChange, onIgnore, onEdit, onAdd }: {
  query: ReturnType<typeof useReport<"recurring">>;
  suggestions: SuggestedBill[]; open: boolean; onOpenChange: (open: boolean) => void; onIgnore: (bill: SuggestedBill) => void;
  bills: BillsSummary; onEdit: (bill: Bill) => void; onAdd: (bill: SuggestedBill) => void;
}) {
  const report = query.data;
  if (query.isLoadingError) return <Button variant="outline" onClick={() => void query.refetch()}>Retry recurring charge review</Button>;
  if (!report) return null;
  const schedules = [...bills.otherBills, ...[...bills.dueSoon, ...bills.upcoming, ...bills.paidThisMonth].map(r => r.bill)];
  const review = report.flags.flatMap(flag => {
    const bill = schedules.find(b => b.id === flag.recurrenceId);
    if (!bill) return [];
    const price = flag.kind === "price_change";
    const detail = price ? "Last charge " + fmtCents(flag.latestCents) + " on " + formatPeriodDate(flag.latestDate) +
      " · Scheduled " + fmtCents(flag.expectedCents) + " · " + fmtCents(Math.abs(flag.annualChangeCents)) +
      (flag.annualChangeCents > 0 ? " more" : " less") + " a year if it repeats" :
      "No matching charge since " + formatPeriodDate(flag.expectedSince) + ". Still active?";
    const params = new URLSearchParams({ range: "all", metric: "gross", accounts: bill.accountId, payee: flag.payeeName ?? bill.name });
    return [<li key={flag.kind + bill.id} className="flex flex-wrap items-center justify-between gap-3 border-bs py-3">
      <div className="min-w-0 flex-1 basis-60"><strong className="wrap-anywhere">{bill.name}</strong>
        <p className="text-muted-foreground">{detail}</p></div>
      <div className="flex flex-wrap items-center gap-3">
        <Link className="focus-ring rounded-xs text-primary hover:underline active:opacity-75" to={"/transactions?" + params}>Review charges</Link>
        <Button variant="outline" size="sm" onClick={() => onEdit(price ? { ...bill, amountCents: -flag.latestCents } : bill)}>
          {price ? "Review new amount" : "Check schedule"}
        </Button>
      </div>
    </li>];
  });
  const latest = report.monthly.at(-1);
  if (!review.length && !suggestions.length && !latest?.committedCents) return null;
  const max = Math.max(1, ...report.monthly.flatMap(row => [row.committedCents, Math.abs(row.actualCents)]));
  const amount = moneyColumn(report.monthly.map(row => row.actualCents));
  const count = review.length + suggestions.length;
  return <details id="recurring-charges" open={open} onToggle={event => { if (event.target === event.currentTarget) onOpenChange(event.currentTarget.open); }} className="surface p-4 text-sm @2xl/page:px-6">
    <summary className="focus-ring cursor-pointer rounded-xs font-semibold active:opacity-75">
      Recurring charges{count > 0 ? ` · ${count} to review` : ""}
    </summary>
    <ul>
      {review}
      {suggestions.map(s => <li key={s.accountId + s.payeeName} className="flex flex-wrap items-center justify-between gap-3 border-bs py-3">
        <div className="min-w-0 flex-1 basis-60"><strong className="wrap-anywhere">{s.payeeName}</strong>
          <p className="text-muted-foreground">Three monthly charges of {fmtCents(-s.amountCents)}. Next likely on {formatPeriodDate(s.nextDueDate)}.</p></div>
        <Link className="focus-ring rounded-xs text-primary hover:underline active:opacity-75" to={"/transactions?" + new URLSearchParams({
          range: "custom", start: s.firstDate, end: report.asOf, metric: "gross", accounts: s.accountId, payee: s.payeeName,
        })}>Review charges</Link>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => onAdd(s)}>Add as bill</Button>
          <Button variant="ghost" size="sm" aria-label={`Ignore ${s.payeeName}`} onClick={() => onIgnore(s)}>Ignore</Button>
        </div>
      </li>)}
    </ul>
    {!!latest?.committedCents && <details>
      <summary className="focus-ring cursor-pointer rounded-xs font-semibold hover:underline active:opacity-75">{fmtCents(latest.committedCents)} monthly average at current rates</summary>
      <p className="py-2 text-muted-foreground">Spending at scheduled merchants, including other purchases and refunds. The marker shows what today’s bills average each month.</p>
      {report.monthly.map(row => <div key={row.month} className="grid min-h-7 grid-cols-[4.5rem_1fr_auto] items-center gap-2 tabular-nums">
        <span>{row.month}</span>
        <span className="relative h-2 rounded-xs bg-muted">
          <span className="block h-full rounded-xs bg-primary" style={{ inlineSize: Math.max(0, row.actualCents) / max * 100 + "%" }} />
          <span className="absolute -inset-bs-0.75 block h-3.5 border-s-2 border-foreground" style={{ insetInlineStart: row.committedCents / max * 100 + "%" }} />
        </span>
        <span className="min-w-24 text-end">{amount(row.actualCents)}</span>
      </div>)}
    </details>}
  </details>;
}
