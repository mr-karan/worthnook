import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router";
import { ChevronRight, FileUp, Landmark, List, MoreHorizontal, PencilLine, Plus, Scale, Settings2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { fmtCents } from "@/lib/money";
import { useAccounts } from "@/api/accounts";
import { useHouseholdToday } from "@/api/householdToday";
import { balanceDisplay, type BalanceDisplay } from "@/components/shell/balanceDisplay";
import { accountRegisterUrl, balanceIsOwed, groupAccountsForNav, isTrackingKind, type AccountNavGroup } from "@/components/shell/nav";
import { useNetPosition } from "@/api/netPosition";
import { activityEvidenceUrl } from "./overview/evidence";
import { useAccountActivity, type AccountActivity } from "@/api/transactions";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useSignedIn } from "@/hooks/useSession";
import { PageHeader } from "@/components/PageHeader";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";
import { ReconcileDialog } from "./accounts/ReconcileDialog";
import { UpdateBalanceDialog } from "./accounts/UpdateBalanceDialog";
import { NetPositionSummary } from "./accounts/NetPositionSummary";
import { AccountSettingsDialog } from "@/components/accounts/AccountSettingsDialog";
import { AddAccountDialog } from "@/components/accounts/AddAccountDialog";
import type { Account } from "@/lib/types";

/** Below this width a full amount cannot sit beside a full name, so rows stack. */
const STACKED_QUERY = "(max-width: 55rem)";

type DateRange = { startDate: string; endDate: string };

function prettyKind(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1).replaceAll("_", " ");
}

export function AccountsPage() {
  const connected = useSignedIn();
  const todayQ = useHouseholdToday(connected);
  const period = todayQ.data?.period;
  // Spending counts the month to date, as Overview does. The full month is shown, not counted.
  const range = useMemo(() => ({ startDate: period?.startDate ?? "2000-01-01", endDate: period?.endDate ?? "2000-01-01" }), [period]);
  const [reconcileTarget, setReconcileTarget] = useState<{ id: string; name: string } | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<Account | null>(null);
  const [balanceTarget, setBalanceTarget] = useState<Account | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const stacked = useMediaQuery(STACKED_QUERY);

  const accountsQ = useAccounts(connected);
  const netPositionQ = useNetPosition(connected);
  const txnQ = useAccountActivity(range, connected && Boolean(todayQ.today));

  const accounts = accountsQ.data ?? [];
  const active = useMemo(
    () => accounts.filter((a) => !a.archived).sort((a, b) => a.sortOrder - b.sortOrder),
    [accounts],
  );
  const groups = useMemo(() => groupAccountsForNav(active), [active]);

  const activityByAccount = useMemo(
    () => new Map((txnQ.data ?? []).map((activity) => [activity.accountId, activity])),
    [txnQ.data],
  );
  const activity = {
    byAccount: activityByAccount,
    loading: txnQ.isLoading || (!todayQ.today && !todayQ.isError),
    error: txnQ.isError || todayQ.isError,
  };
  const actions = {
    onReconcile: (a: Account) => setReconcileTarget({ id: a.id, name: a.name }),
    onUpdateBalance: setBalanceTarget,
    onEditSettings: setSettingsTarget,
  };

  return (
    <>
      <PageHeader title="Accounts" actions={
        <>
          <Link to="/transactions?range=year" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <List data-icon="inline-start" aria-hidden="true" />
            All activity
          </Link>
          <Link to="/import" className={buttonVariants({ variant: "secondary", size: "sm" })}>
            <FileUp data-icon="inline-start" aria-hidden="true" />
            Upload statement
          </Link>
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <Plus data-icon="inline-start" aria-hidden="true" />
            Add account
          </Button>
        </>
      } />

      {period ? <p className="text-sm text-muted-foreground" data-slot="accounts-month-range">
        {formatPeriodRange(period.startDate, period.cycleEnd)} · Through {formatPeriodDate(period.endDate)}
      </p> : null}
      {todayQ.isError || txnQ.isError ? <ErrorState
        message={todayQ.isError ? "Could not load the household date. Monthly spending is unavailable." : "Could not load monthly spending."}
        onRetry={() => { if (todayQ.isError) void todayQ.refetch(); else void txnQ.refetch(); }}
      /> : null}
      {active.length > 0 ? <NetPositionSummary query={netPositionQ} /> : null}
      {accountsQ.isError ? (
        <ErrorState message={accountsQ.error?.message} onRetry={() => void accountsQ.refetch()} />
      ) : accountsQ.isLoading ? (
        <Skeleton className="h-88 w-full" />
      ) : active.length === 0 ? (
        <EmptyState icon={Landmark} title="No accounts yet." hint="Add a bank account, wallet or card to see its balance here."
          action={{ label: "Add account", onClick: () => setAddOpen(true) }} />
      ) : stacked ? (
        <AccountsList groups={groups} range={range} activity={activity} {...actions} />
      ) : (
        <AccountsTable groups={groups} range={range} activity={activity} {...actions} />
      )}

      <AddAccountDialog open={addOpen} onOpenChange={setAddOpen} />
      <ReconcileDialog
        open={reconcileTarget !== null}
        onOpenChange={(o) => {
          if (!o) setReconcileTarget(null);
        }}
        account={reconcileTarget}
      />
      {balanceTarget ? (
        <UpdateBalanceDialog
          key={balanceTarget.id}
          account={balanceTarget}
          onClose={() => setBalanceTarget(null)}
        />
      ) : null}
      <AccountSettingsDialog
        account={settingsTarget}
        onOpenChange={(o) => {
          if (!o) setSettingsTarget(null);
        }}
      />
    </>
  );
}

interface RegisterProps {
  groups: AccountNavGroup[];
  range: DateRange;
  activity: { byAccount: Map<string, AccountActivity>; loading: boolean; error: boolean };
  onReconcile: (account: Account) => void;
  onUpdateBalance: (account: Account) => void;
  onEditSettings: (account: Account) => void;
}

function AccountsTable({ groups, range, activity, onReconcile, onUpdateBalance, onEditSettings }: RegisterProps) {
  return (
    <div className="w-full overflow-x-auto">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>Account</TableHead>
            <TableHead className="w-44 text-right">Spent this month</TableHead>
            <TableHead className="w-44 text-right">Balance</TableHead>
            <TableHead className="w-20"><span className="sr-only">Account actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              {/* A filled band per group carries the group's total, like Plan's category groups. */}
              <TableRow className="bg-muted font-semibold hover:bg-muted">
                <TableCell className="py-2">{g.label}</TableCell>
                <TableCell className="py-2" />
                <BalanceCell display={balanceDisplay(g.key === "credit", g.totalCents)} className="py-2" />
                <TableCell />
              </TableRow>
              {g.accounts.map((a) => (
                <TableRow key={a.id} className="h-12">
                  <TableCell>
                    <Link data-slot="account-link" to={accountRegisterUrl(a.id, "all")} className="flex min-w-0 flex-col hover:underline">
                      <span className="truncate font-medium">{a.name}</span>
                      <span data-slot="account-kind" className="text-xs text-muted-foreground">{prettyKind(a.kind)}</span>
                    </Link>
                  </TableCell>
                  <TableCell className="text-right">
                    <SpendFigure account={a} range={range} activity={activity} />
                  </TableCell>
                  <BalanceCell display={balanceDisplay(balanceIsOwed(a.kind), a.balanceCents)} />
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <IconAction label={`Owner and billing for ${a.name}`} onClick={() => onEditSettings(a)}>
                        <Settings2 />
                      </IconAction>
                      {isTrackingKind(a.kind) ? (
                        <IconAction label={`Update balance of ${a.name}`} onClick={() => onUpdateBalance(a)}>
                          <PencilLine />
                        </IconAction>
                      ) : (
                        <IconAction label={`Reconcile ${a.name}`} onClick={() => onReconcile(a)}>
                          <Scale />
                        </IconAction>
                      )}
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

function AccountsList({ groups, range, activity, onReconcile, onUpdateBalance, onEditSettings }: RegisterProps) {
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => {
        const total = balanceDisplay(g.key === "credit", g.totalCents);
        return (
          <section key={g.key} aria-label={g.label}>
            <header className="flex items-baseline justify-between gap-3 rounded-md bg-muted px-3 py-2">
              <h2 className="font-semibold">{g.label}</h2>
              <span className={cn("text-sm font-semibold tabular-nums", total.negative && "text-destructive")}>{total.text}</span>
            </header>
            <ul className="flex flex-col divide-y">
              {g.accounts.map((a) => {
                const balance = balanceDisplay(balanceIsOwed(a.kind), a.balanceCents);
                return (
                  <li key={a.id} data-slot="account-card" className="flex flex-col gap-2 px-3 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <Link data-slot="account-link" to={accountRegisterUrl(a.id, "all")} className="flex min-w-0 flex-col py-1 hover:underline">
                        <span className="font-medium">{a.name}</span>
                        <span data-slot="account-kind" className="text-xs text-muted-foreground">{prettyKind(a.kind)}</span>
                      </Link>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={<Button variant="ghost" size="icon" className="size-11 shrink-0" />}
                          aria-label={`Actions for ${a.name}`}
                        >
                          <MoreHorizontal aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-48">
                          <DropdownMenuGroup>
                            <DropdownMenuItem onClick={() => onEditSettings(a)}>
                              <Settings2 aria-hidden="true" />
                              Owner and billing
                            </DropdownMenuItem>
                            {isTrackingKind(a.kind) ? (
                              <DropdownMenuItem onClick={() => onUpdateBalance(a)}>
                                <PencilLine aria-hidden="true" />
                                Update balance
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem onClick={() => onReconcile(a)}>
                                <Scale aria-hidden="true" />
                                Reconcile
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {/* Own line, so neither figure is cut short. */}
                    <dl className="grid grid-cols-2 gap-3">
                      <div className="flex flex-col">
                        <dt className="text-sm text-muted-foreground">Spent this month</dt>
                        <dd className="text-base"><SpendFigure account={a} range={range} activity={activity} /></dd>
                      </div>
                      <div className="flex flex-col text-right">
                        <dt className="text-sm text-muted-foreground">Balance</dt>
                        <dd data-slot="account-balance" className={cn("text-base tabular-nums", balance.negative && "text-destructive")}>{balance.text}</dd>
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

/** An unknown figure is named, never shown as zero. */
function SpendFigure({ account, range, activity }: { account: Account; range: DateRange; activity: RegisterProps["activity"] }) {
  const row = activity.byAccount.get(account.id);
  if (activity.error) return <span className="text-muted-foreground">Unavailable</span>;
  if (activity.loading) return <span className="text-muted-foreground">Loading</span>;
  if (!row) return <span className="text-muted-foreground">No activity</span>;
  return (
    <Link
      data-slot="account-spend"
      to={accountSpendUrl(account.id, range)}
      className="inline-flex items-center gap-1 tabular-nums hover:underline"
      aria-label={`Spent this month in ${account.name}, ${fmtCents(row.spentCents)}, ${row.entries} ${row.entries === 1 ? "entry" : "entries"}`}
    >
      {fmtCents(row.spentCents)}
      <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

function BalanceCell({ display, className }: { display: BalanceDisplay; className?: string }) {
  return (
    <TableCell className={cn("text-right tabular-nums", display.negative && "text-destructive", className)}>
      {display.text}
    </TableCell>
  );
}

function accountSpendUrl(accountId: string, range: DateRange): string {
  const params = new URLSearchParams(activityEvidenceUrl(range, "spending").split("?")[1]);
  params.set("accounts", accountId);
  return `/transactions?${params}`;
}
