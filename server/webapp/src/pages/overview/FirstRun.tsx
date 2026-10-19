import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Check } from "lucide-react";

import type { Standing } from "@/api/standing";
import { Button, buttonVariants } from "@/components/ui/button";
import { useShellActions } from "@/components/shell/shellActions";
import { cn } from "@/lib/utils";

type Setup = Standing["setup"];

const FIRST_RUN_DISMISSED_STORAGE = "worthnook_overview_first_run_dismissed";

export function showFirstRun(setup: Setup, dismissed: boolean): boolean {
  return !dismissed && !(setup.hasAccount && setup.hasAssigned && setup.hasTransaction);
}

/** Per-browser, not server state. Storage can be absent or throw; then it holds for this page only. */
export function useFirstRunDismissal(): [boolean, () => void] {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.localStorage.getItem(FIRST_RUN_DISMISSED_STORAGE) === "1";
    } catch {
      return false;
    }
  });
  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(FIRST_RUN_DISMISSED_STORAGE, "1");
    } catch {
      // The in-memory state still hides the steps for this page.
    }
  };
  return [dismissed, dismiss];
}

export function FirstRun({ setup, onDismiss }: { setup: Setup; onDismiss: () => void }) {
  const shell = useShellActions();
  const done = [setup.hasAccount, setup.hasAssigned, setup.hasTransaction];
  const current = done.indexOf(false);
  const primary = (index: number) => (index === current ? "default" : "outline");
  return (
    <section data-slot="first-run" aria-labelledby="first-run-title" className="flex max-w-3xl flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id="first-run-title" className="font-heading text-base font-semibold tracking-tight">First steps</h2>
          <p className="text-sm text-muted-foreground">Do these three steps. Then this page shows where your money stands.</p>
        </div>
        <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={onDismiss}>Not now</Button>
      </div>
      <ol className="flex flex-col border-t border-foreground/70">
        <Step number={1} done={done[0]} title="Add your accounts"
          detail="Add each bank, cash and card account with its starting balance.">
          <Button variant={primary(0)} onClick={shell.openAddAccount}>Add account</Button>
        </Step>
        <Step number={2} done={done[1]} title="Assign money to categories"
          detail="In Plan, enter amounts in the Assigned column until Ready to Assign is zero.">
          <Link to="/budget" className={cn(buttonVariants({ variant: primary(1) }))}>Open Plan</Link>
        </Step>
        <Step number={3} done={done[2]} title="Log an expense or upload a statement"
          detail="Log one expense, or import a bank statement for an account.">
          <Button variant={primary(2)} onClick={shell.openLogExpense}>Log expense</Button>
          <Link to="/import" className={cn(buttonVariants({ variant: "outline" }))}>Upload statement</Link>
        </Step>
      </ol>
    </section>
  );
}

function Step({ number, done, title, detail, children }: {
  number: number; done: boolean; title: string; detail: string; children: ReactNode;
}) {
  return (
    <li data-slot="first-run-step" data-done={done || undefined}
      className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-3 border-b py-4 sm:grid-cols-[1.5rem_minmax(0,1fr)_auto] sm:items-center">
      <span className="self-baseline text-sm font-semibold tabular-nums text-muted-foreground sm:self-center">
        {done ? <Check className="size-4" aria-label="Done" /> : number}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className={cn("text-sm font-medium", done && "text-muted-foreground")}>{title}</h3>
        <p className="text-sm text-muted-foreground">{detail}</p>
      </div>
      {done ? null : <div className="col-start-2 flex flex-wrap gap-2 sm:col-start-3">{children}</div>}
    </li>
  );
}
