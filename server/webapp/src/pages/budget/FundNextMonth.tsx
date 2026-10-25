import { CalendarCheck } from "lucide-react";

import { useAutoAssign } from "@/api/budget";
import { useMonthAhead } from "@/api/monthAhead";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { monthName } from "@/lib/dates";
import { fmtCents } from "@/lib/money";
import { useUndo } from "@/undo/UndoProvider";

const INCOME_BASIS: Record<number, string> = {
  1: "Expected income is your last complete month of income.",
  2: "Expected income is the lower of your last 2 complete months of income.",
  3: "Expected income is the middle of your last 3 complete months of income.",
};

/** Shown on the current month: funds next month at its targets with the server's Auto-Assign. */
export function FundNextMonth({ month }: { month: string }) {
  const query = useMonthAhead();
  const autoAssign = useAutoAssign();
  const { trackAssignBatch } = useUndo();
  const data = query.data;
  if (!data || data.month !== month || data.state === "no_targets") return null;
  const { next, expectedIncome } = data;
  const name = monthName(next.month);

  const fund = () => autoAssign.mutate({ month: next.month, strategy: "underfunded" }, {
    onSuccess: ({ changes }) => changes.length > 0
      ? trackAssignBatch({ month: next.month, label: `${name} funded`, assignments: changes })
      : toast.add({ title: "Nothing changed." }),
    onError: (error) => toast.add({ title: error instanceof Error ? error.message : "Could not assign. Try again.", type: "error" }),
  });

  return (
    <section data-slot="fund-next-month" aria-labelledby="fund-next-month" className="flex flex-col gap-3 rounded-2xl border px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="fund-next-month" className="font-heading text-base font-medium">Next month: {name}</h3>
        {next.toGoCents === 0
          ? <span className="text-sm text-money-in">{name} is funded.</span>
          : (
            <Button size="sm" variant="outline" onClick={fund} disabled={autoAssign.isPending || next.assignableCents === 0}>
              <CalendarCheck data-icon="inline-start" aria-hidden="true" /> Fund {name} {fmtCents(next.assignableCents)}
            </Button>
          )}
      </div>
      <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
        <div className="flex justify-between gap-3 sm:block">
          <dt className="text-muted-foreground">Targets against expected income</dt>
          <dd data-slot="targets-vs-income" className="tabular-nums">
            {expectedIncome.cents === null
              ? <>{fmtCents(next.targetsCostCents)} <span className="text-muted-foreground">· income not known yet</span></>
              : <>{fmtCents(next.targetsCostCents)} of {fmtCents(expectedIncome.cents)}</>}
          </dd>
        </div>
        <div className="flex justify-between gap-3 sm:block">
          <dt className="text-muted-foreground">Assigned to {name}</dt>
          <dd className="tabular-nums">
            {fmtCents(next.assignedCents)}{next.toGoCents > 0 ? <span className="text-muted-foreground"> · needs {fmtCents(next.toGoCents)} more</span> : null}
          </dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">
        {expectedIncome.cents === null
          ? "Expected income shows after one complete month with income."
          : INCOME_BASIS[expectedIncome.basisMonths] ?? INCOME_BASIS[3]}
        {next.toGoCents > 0 && next.assignableCents < next.toGoCents ? ` Ready to Assign covers ${fmtCents(next.assignableCents)} of it now.` : ""}
      </p>
    </section>
  );
}
