import { Fragment, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Banknote, CalendarDays, ChevronRight, CreditCard, Landmark, List, Plus, Settings2 } from "lucide-react";

import { cn } from "cn";
import type { DateRange } from "@/lib/dates";
import { fmtExact, moneyColumn } from "@/lib/money";
import { useAccounts } from "@/api/accounts";
import { useBootstrap } from "@/api/ledger";
import { balanceDisplay, type BalanceDisplay } from "@/components/shell/balanceDisplay";
import { UpcomingBalance } from "@/components/accounts/UpcomingBalance";
import { accountRegisterUrl, balanceIsOwed, groupAccountsForNav, type AccountNavGroup } from "@/components/shell/nav";
import { activityEvidenceUrl } from "./overview/evidence";
import { useAccountActivity, type AccountActivity } from "@/api/transactions";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { accountLogo, BrandLogo } from "@/components/BrandLogo";
import { PageHeader } from "@/components/PageHeader";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState, ErrorState } from "@/components/states";
import { formatPeriodRange } from "./overview/periodDates";
import { AccountDialog, accountKindLabel } from "@/components/accounts/AccountDialog";
import type { Account } from "@/lib/types";
import { CashCalendar } from "./accounts/CashCalendar";
import { ReconcileDialog } from "./accounts/ReconcileDialog";
import { WeeklyBalanceCheck } from "./accounts/WeeklyBalanceCheck";

const STACKED_QUERY = "(max-width: 55rem)";

export function AccountsPage() {
  const [params] = useSearchParams();
  return params.get("view") === "calendar" ? <CashCalendar /> : <AccountBalances />;
}

function AccountBalances() {
  const boot = useBootstrap();
  const period = boot.data?.period;
  const today = boot.data?.today;
  // Spending counts the month to date, as Overview does.
  const range = useMemo(() => (period && today ? { startDate: period.startDate, endDate: today } : undefined), [period, today]);
  const [editTarget, setEditTarget] = useState<Account | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const stacked = useMediaQuery(STACKED_QUERY);

  const accountsQ = useAccounts();
  const txnQ = useAccountActivity(range);

  const accounts = accountsQ.data ?? [];
  const active = useMemo(
    () => accounts.filter((a) => !a.archived).sort((a, b) => a.sortOrder - b.sortOrder),
    [accounts],
  );
  const groups = useMemo(() => groupAccountsForNav(active), [active]);
  const archived = useMemo(() => accounts.filter((a) => a.archived), [accounts]);

  const activityByAccount = useMemo(
    () => new Map((txnQ.data ?? []).map((activity) => [activity.accountId, activity])),
    [txnQ.data],
  );
  const activity = {
    byAccount: activityByAccount,
    loading: txnQ.isLoading || range === undefined,
    error: txnQ.isLoadingError || boot.isLoadingError,
  };
  const openDialog = (account: Account | null) => {
    setEditTarget(account);
    setDialogOpen(true);
  };
  const [params, setParams] = useSearchParams();
  const review = active.find(account => account.id === params.get("reconcile"));
  const setReview = (account: Account | null) => {
    const next = new URLSearchParams(params);
    if (account) next.set("reconcile", account.id);
    else next.delete("reconcile");
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const actions = { onEdit: openDialog, onReview: setReview };

  return (
    <>
      <PageHeader title="Accounts" actions={
        <>
          <Link to="/accounts?view=calendar" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <CalendarDays data-icon="inline-start" aria-hidden="true" />
            Cash flow
          </Link>
          <Link to="/transactions?range=year" className={buttonVariants({ variant: "ghost", size: "sm-or-icon" })} title="All activity">
            <List data-icon="inline-start" aria-hidden="true" />
            <span className="@max-md/page:sr-only">All activity</span>
          </Link>
          <Button size="sm" aria-label="Add account" onClick={() => openDialog(null)}>
            <Plus data-icon="inline-start" aria-hidden="true" />
            Add<span className="@max-md/page:hidden"> account</span>
          </Button>
        </>
      } />

      <div className="flex flex-wrap items-center justify-between gap-2">
        {period && today ? <p className="text-sm text-muted-foreground" data-slot="accounts-month-range">
          Spending · {formatPeriodRange(period.startDate, today)}
        </p> : null}
        {boot.data && <WeeklyBalanceCheck data={boot.data} />}
      </div>
      {boot.isLoadingError || txnQ.isLoadingError ? <ErrorState
        message={boot.isLoadingError ? "Could not load the household date. Monthly spending is unavailable." : "Could not load monthly spending."}
        onRetry={() => { if (boot.isLoadingError) void boot.refetch(); else void txnQ.refetch(); }}
      /> : null}
      {accountsQ.isLoadingError ? (
        <ErrorState message={accountsQ.error?.message} onRetry={() => void accountsQ.refetch()} />
      ) : accountsQ.isLoading ? (
        <Skeleton className="h-88 w-full" />
      ) : active.length === 0 ? (
        <EmptyState icon={Landmark} title="No accounts yet." hint="Add a bank account, wallet or card to see its balance here."
          action={{ label: "Add account", onClick: () => openDialog(null) }} />
      ) : stacked ? (
        <AccountsList groups={groups} range={range} activity={activity} {...actions} />
      ) : (
        <AccountsTable groups={groups} range={range} activity={activity} {...actions} />
      )}
      {archived.length > 0 ? (
        <section aria-label="Archived accounts" className="flex flex-col gap-2">
          <h2 className="eyebrow">Archived</h2>
          <ul className="flex flex-wrap gap-2">
            {archived.map((a) => (
              <li key={a.id}>
                <Button variant="outline" size="sm" onClick={() => openDialog(a)} aria-label={`Edit archived account ${a.name}`}>
                  {a.name}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {review && <ReconcileDialog key={review.id} account={review} onClose={() => setReview(null)} />}
      <AccountDialog account={editTarget} open={dialogOpen} onOpenChange={setDialogOpen} />
    </>
  );
}

interface RegisterProps {
  groups: AccountNavGroup[];
  range: DateRange | undefined;
  activity: { byAccount: Map<string, AccountActivity>; loading: boolean; error: boolean };
  onEdit: (account: Account) => void;
  onReview: (account: Account) => void;
}

function AccountLabel({ account }: { account: Account }) {
  const Icon = account.kind === "credit_card" ? CreditCard : account.kind === "cash" ? Banknote : Landmark;
  const logo = accountLogo(account.name);
  return (
    <Link data-slot="account-link" to={accountRegisterUrl(account.id)} className="focus-ring grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 rounded-lg py-1 hover:underline @max-md/page:block">
      {logo ? <BrandLogo id={logo} className="row-span-2 size-9 @max-md/page:hidden" />
        : <Icon aria-hidden="true" className="row-span-2 size-9 rounded-lg @max-md/page:hidden bg-primary/10 p-2 text-primary" />}
      <span className="wrap-anywhere whitespace-normal font-semibold">{account.name}</span>
      <span data-slot="account-kind" className="block text-xs text-muted-foreground tabular-nums">
        {accountKindLabel(account.kind)}{account.last4 ? ` ·· ${account.last4}` : ""}
      </span>
    </Link>
  );
}

function accountColumns({ groups, activity }: RegisterProps) {
  const accounts = groups.flatMap(group => group.accounts);
  return {
    balance: moneyColumn(accounts.map(account => account.balanceCents)),
    spending: moneyColumn(accounts.map(account => activity.byAccount.get(account.id)?.spentCents ?? 0)),
  };
}

function AccountsTable(props: RegisterProps) {
  const { groups, range, activity, onEdit, onReview } = props;
  const { balance, spending } = accountColumns(props);
  return (
    <div className="w-full overflow-x-auto overscroll-x-contain surface shadow-xs dark:shadow-none">
      <Table label="Accounts" className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>Account</TableHead>
            <TableHead numeric className="w-44">Spent this month</TableHead>
            <TableHead numeric className="w-44">Balance</TableHead>
            <TableHead className="w-44"><span className="sr-only">Account actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              <TableRow variant="group">
                <TableCell className="py-2">{g.label}</TableCell>
                <TableCell className="py-2" />
                <BalanceCell display={balanceDisplay(g.key === "credit", g.totalCents, balance)} className="py-2" />
                <TableCell />
              </TableRow>
              {g.accounts.map((a) => (
                <TableRow key={a.id} className="h-12">
                  <TableCell><AccountLabel account={a} /></TableCell>
                  <TableCell numeric>
                    <SpendFigure account={a} range={range} activity={activity} format={spending} />
                  </TableCell>
                  <BalanceCell display={balanceDisplay(balanceIsOwed(a.kind), a.balanceCents, balance)}><UpcomingBalance account={a} /></BalanceCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => onReview(a)} aria-label={`Check balance of ${a.name}`}>Check balance</Button>
                      <IconAction label={`Edit ${a.name}`} onClick={() => onEdit(a)}>
                        <Settings2 />
                      </IconAction>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </Fragment>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" onClick={onClick} aria-label={label} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function AccountsList(props: RegisterProps) {
  const { groups, range, activity, onEdit, onReview } = props;
  const columns = accountColumns(props);
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => {
        const total = balanceDisplay(g.key === "credit", g.totalCents, columns.balance);
        return (
          <section key={g.key} aria-label={g.label} className="overflow-clip surface shadow-xs dark:shadow-none">
            <header className="flex items-baseline justify-between gap-3 bg-muted px-4 py-2.5">
              <h2 className="font-semibold">{g.label}</h2>
              <span className={cn("text-sm font-semibold tabular-nums", total.negative && "text-destructive")}>{total.text}</span>
            </header>
            <ul className="flex flex-col divide-y">
              {g.accounts.map((a) => {
                const balance = balanceDisplay(balanceIsOwed(a.kind), a.balanceCents, columns.balance);
                return (
                  <li key={a.id} data-slot="account-card" className="flex flex-col gap-2 px-4 py-3">
                    <div className="flex items-center justify-between gap-1">
                      <AccountLabel account={a} />
                      <Button variant="ghost" size="sm" className="ms-auto" onClick={() => onReview(a)} aria-label={`Check balance of ${a.name}`}>Check balance</Button>
                      <Button variant="ghost" size="icon-touch" aria-label={`Edit ${a.name}`} onClick={() => onEdit(a)}>
                        <Settings2 aria-hidden="true" />
                      </Button>
                    </div>
                    <dl className="grid grid-cols-2 gap-3">
                      <div className="flex flex-col">
                        <dt className="text-sm text-muted-foreground">Spent this month</dt>
                        <dd className="flex min-h-(--touch) items-center text-base"><SpendFigure account={a} range={range} activity={activity} format={columns.spending} /></dd>
                      </div>
                      <div className="flex flex-col text-end">
                        <dt className="text-sm text-muted-foreground">Balance</dt>
                        <dd data-slot="account-balance" className={cn("flex min-h-(--touch) items-center justify-end text-base tabular-nums wrap-anywhere", balance.negative && "text-destructive")}>{balance.text}</dd>
                        <dd><UpcomingBalance account={a} /></dd>
                      </div>
                    </dl>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function SpendFigure({ account, range, activity, format }: { format: (cents: number) => string; account: Account; range: DateRange | undefined; activity: RegisterProps["activity"] }) {
  const row = activity.byAccount.get(account.id);
  if (activity.error) return <span className="text-muted-foreground">Unavailable</span>;
  if (activity.loading) return <span className="text-muted-foreground">Loading</span>;
  if (!row || !range) return <span className="text-muted-foreground">No activity</span>;
  return (
    <Link
      data-slot="account-spend"
      to={accountSpendUrl(account.id, range)}
      className="inline-flex items-center gap-1 tabular-nums hover:underline"
      aria-label={`Spent this month in ${account.name}, ${fmtExact(row.spentCents)}, ${row.entries} ${row.entries === 1 ? "transaction" : "transactions"}`}
    >
      {format(row.spentCents)}
      <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

function BalanceCell({ display, className, children }: { display: BalanceDisplay; className?: string; children?: React.ReactNode }) {
  return (
    <TableCell numeric className={className}>
      <span className={display.negative ? "text-destructive" : undefined}>{display.text}</span>
      {children}
    </TableCell>
  );
}

function accountSpendUrl(accountId: string, range: DateRange): string {
  const params = new URLSearchParams(activityEvidenceUrl(range, "spending").split("?")[1]);
  params.set("accounts", accountId);
  return `/transactions?${params}`;
}
