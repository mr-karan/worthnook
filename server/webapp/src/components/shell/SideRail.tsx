import { useMemo, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Link, useLocation } from "react-router";

import { useAccounts } from "@/api/accounts";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ThemeToggle } from "./ThemeToggle";
import { AccountMenu } from "./AccountMenu";
import { balanceDisplay } from "./balanceDisplay";
import {
  PRIMARY_NAV,
  accountGroupStorageKey,
  accountRegisterUrl,
  groupAccountsForNav,
  isNavItemActive,
  selectedAccountId,
  type AccountNavGroup,
  type NavItem,
} from "./nav";

const DISCLOSURE_TRIGGER = <Button variant="ghost" size="sm" className="w-full justify-start px-2 text-xs text-muted-foreground aria-expanded:bg-transparent" />;

export function SideRail({ onOpenAddAccount }: { onOpenAddAccount: () => void }) {
  const location = useLocation();
  const accountsQ = useAccounts();
  const accountGroups = useMemo(() => groupAccountsForNav(accountsQ.data ?? []), [accountsQ.data]);
  const currentAccountId = selectedAccountId(location.pathname, location.search);
  const [balancesOpen, setBalancesOpen] = usePersistedDisclosure("wn.nav.balances", false);

  return (
    <aside className="flex w-60 shrink-0 flex-col gap-5 overflow-y-auto bg-sidebar py-5 text-sidebar-foreground xl:w-64">
      <Link
        to="/overview"
        className="focus-ring mx-3 flex items-center gap-2.5 rounded-lg px-2 py-1 font-heading text-lg font-bold tracking-[-0.02em]"
      >
        <span
          className="grid size-7 place-items-center rounded-lg bg-sidebar-primary font-sans text-sm font-extrabold text-sidebar-primary-foreground"
          aria-hidden="true"
        >
          W
        </span>
        <span>Worthnook</span>
      </Link>

      <nav aria-label="Workspace" className="flex flex-1 flex-col gap-5 px-3">
        <div className="flex flex-col gap-0.5" role="group" aria-label="Money workflow">
          {PRIMARY_NAV.map((item) => (
            <SpineLink
              item={item}
              active={isNavItemActive(item, location.pathname, currentAccountId) && "page"}
              key={item.to}
            />
          ))}
        </div>

        <section className="flex flex-col gap-0.5" aria-label="Balances">
          <Collapsible open={balancesOpen} onOpenChange={setBalancesOpen}>
            <CollapsibleTrigger render={DISCLOSURE_TRIGGER}>
              <span>Balances</span>
              <ChevronDown
                className="ml-auto size-3.5 transition-transform group-data-panel-open/button:rotate-180"
                aria-hidden="true"
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1 flex flex-col gap-2 pl-2">
              {accountsQ.isLoading ? (
                <p className="px-2 text-xs text-muted-foreground">Loading accounts…</p>
              ) : accountsQ.isError ? (
                <p className="px-2 text-xs text-destructive" role="alert">
                  Could not load accounts.{" "}
                  <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => void accountsQ.refetch()}>Retry</Button>
                </p>
              ) : accountGroups.length === 0 ? (
                <p className="px-2 text-xs text-muted-foreground">No active accounts</p>
              ) : (
                accountGroups.map((group) => (
                  <AccountGroup group={group} currentAccountId={currentAccountId} key={group.key} />
                ))
              )}
              <Button
                variant="ghost"
                size="sm"
                className="justify-start px-2 text-xs text-muted-foreground"
                onClick={onOpenAddAccount}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Add account</span>
              </Button>
            </CollapsibleContent>
          </Collapsible>
        </section>

      </nav>

      <div className="mt-auto flex items-center gap-1 px-3">
        <div className="min-w-0 flex-1">
          <AccountMenu />
        </div>
        <ThemeToggle iconOnly />
      </div>
    </aside>
  );
}

type SpineState = "page" | false;

function SpineLink({ item, active }: { item: NavItem; active: SpineState }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      className={cn(
        "focus-ring flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm font-semibold text-sidebar-foreground/75 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground active:bg-sidebar-accent",
        active === "page" && "bg-sidebar-accent text-sidebar-accent-foreground shadow-xs ring-1 ring-sidebar-border dark:shadow-none",
      )}
      aria-current={active === "page" ? "page" : undefined}
      title={item.label}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
      <span className="truncate">{item.label}</span>
    </Link>
  );
}

function AccountGroup({
  group,
  currentAccountId,
}: {
  group: AccountNavGroup;
  currentAccountId: string | null;
}) {
  const [open, setOpen] = usePersistedDisclosure(accountGroupStorageKey(group.key), true);
  const total = balanceDisplay(group.key === "credit", group.totalCents);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger render={DISCLOSURE_TRIGGER}>
        <ChevronDown
          className="size-3 -rotate-90 transition-transform group-data-panel-open/button:rotate-0"
          aria-hidden="true"
        />
        <span className="truncate">{group.label}</span>
        <span
          className={cn(
            "ml-auto tabular-nums",
            total.negative && "text-destructive",
          )}
        >
          {total.text}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {group.accounts.map((account) => {
          const active = account.id === currentAccountId;
          return (
            <Link
              key={account.id}
              to={accountRegisterUrl(account.id)}
              className={cn(
                "focus-ring block truncate rounded-lg py-1.5 pr-2 pl-7 text-xs text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground active:bg-sidebar-accent",
                active && "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-xs ring-1 ring-sidebar-border dark:shadow-none",
              )}
              aria-current={active ? "page" : undefined}
            >
              <span title={account.name}>{account.name}</span>
            </Link>
          );
        })}
      </CollapsibleContent>
    </Collapsible>
  );
}


// Storage can throw, so every access is guarded and falls back to the default.
function usePersistedDisclosure(
  key: string,
  fallbackOpen: boolean,
): [boolean, (open: boolean) => void] {
  const [open, setOpenState] = useState(() => readStoredOpen(key) ?? fallbackOpen);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    try {
      window.localStorage.setItem(key, next ? "1" : "0");
    } catch {
      // Preference is best-effort; the session still works without it.
    }
  };
  return [open, setOpen];
}

function readStoredOpen(key: string): boolean | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
  }
  return null;
}
