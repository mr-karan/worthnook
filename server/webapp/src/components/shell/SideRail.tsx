import { useState, type ReactNode } from "react";
import { ChevronDown, Keyboard, Plus } from "lucide-react";
import { Link, useLocation } from "react-router";

import { useBootstrap } from "@/api/ledger";
import { Brand } from "./TopBar";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ThemeToggle } from "./ThemeToggle";
import { AccountMenu } from "./AccountMenu";
import { moneyColumn } from "@/lib/money";
import { balanceDisplay } from "./balanceDisplay";
import {
  OUTLOOK_NAV,
  PRIMARY_NAV,
  SETTINGS_NAV,
  accountGroupStorageKey,
  accountRegisterUrl,
  groupAccountsForNav,
  isNavItemActive,
  selectedAccountId,
  type AccountNavGroup,
  type NavItem,
} from "./nav";

export function SideRail({ children, onOpenAddAccount, onShortcuts }: {
  children: ReactNode;
  onOpenAddAccount: () => void;
  onShortcuts: () => void;
}) {
  const { pathname, search } = useLocation();
  const accountId = selectedAccountId(pathname, search);
  const [balancesOpen, setBalancesOpen] = usePersistedDisclosure("wn.nav.balances", true);

  return (
    <aside className="workspace-rail flex w-(--rail-width) shrink-0 flex-col gap-5 bg-sidebar px-3 py-4 text-sidebar-foreground">
      <div className="flex flex-col gap-6 px-2 pbs-2">
        <Brand />
        {children}
      </div>
      <nav aria-label="Workspace" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain">
        <div className="touching-rows flex flex-col gap-1" role="group" aria-label="Money workflow">
          {[...PRIMARY_NAV, ...OUTLOOK_NAV].map((item) => (
            <SpineLink item={item} active={isNavItemActive(item, pathname, accountId)} key={item.to} />
          ))}
        </div>
        <Collapsible open={balancesOpen} onOpenChange={setBalancesOpen} className="border-bs pbs-3">
          <CollapsibleTrigger render={<Button variant="ghost" className="w-full justify-between rounded-lg px-3" />}>
            <span className="eyebrow">Balances</span>
            <ChevronDown className="size-3.5 -rotate-90 group-data-panel-open/button:rotate-0" aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <AccountLinks onOpenAddAccount={onOpenAddAccount} />
          </CollapsibleContent>
        </Collapsible>
      </nav>
      <div className="flex flex-col gap-1 border-bs pbs-2">
        <SpineLink item={SETTINGS_NAV} active={pathname === SETTINGS_NAV.to} />
        <div className="flex items-center">
          <div className="min-w-0 flex-1"><AccountMenu /></div>
          <Button variant="ghost" size="icon" aria-label="Keyboard shortcuts" title="Keyboard shortcuts" onClick={onShortcuts}><Keyboard /></Button>
          <ThemeToggle iconOnly />
        </div>
      </div>
    </aside>
  );
}

function SpineLink({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <Link to={item.to} aria-current={active ? "page" : undefined}
      className={cn("focus-ring flex min-h-10 items-center gap-3 rounded-lg px-3 text-[0.9375rem] font-semibold hover:bg-sidebar-accent active:bg-primary/15",
        active ? "bg-sidebar-accent text-sidebar-primary hover:bg-sidebar-accent" : "text-sidebar-foreground/85")}>
      <Icon className="size-[1.125rem]" strokeWidth={active ? 2.2 : 1.75} aria-hidden="true" />
      {item.label}
    </Link>
  );
}

export function AccountLinks({ onOpenAddAccount, onNavigate }: {
  onOpenAddAccount: () => void;
  onNavigate?: () => void;
}) {
  const { pathname, search } = useLocation();
  const currentAccountId = selectedAccountId(pathname, search);
  const launch = useBootstrap();
  const groups = groupAccountsForNav(launch.data?.accounts ?? []);
  return (
    <section aria-label="Account balances" className="flex flex-col gap-1">
      {launch.isLoading ? <p className="px-3 text-sm text-muted-foreground">Loading accounts…</p>
        : launch.isLoadingError ? <Button variant="link" onClick={() => void launch.refetch()}>Retry loading accounts</Button>
          : groups.map((group) => <AccountGroup key={group.key} group={group} currentAccountId={currentAccountId} onNavigate={onNavigate} />)}
      <Button variant="ghost" size="sm" className="justify-start rounded-lg px-3 text-primary" onClick={onOpenAddAccount}>
        <Plus aria-hidden="true" /> Add account
      </Button>
    </section>
  );
}

function AccountGroup({ group, currentAccountId, onNavigate }: {
  group: AccountNavGroup;
  currentAccountId: string | null;
  onNavigate?: () => void;
}) {
  const [open, setOpen] = usePersistedDisclosure(accountGroupStorageKey(group.key), true);
  const format = moneyColumn(group.accounts.map(account => account.balanceCents));
  const total = balanceDisplay(group.key === "credit", group.totalCents, format);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="w-full justify-start rounded-lg px-3 text-xs text-muted-foreground" />}>
        <ChevronDown className="size-3 -rotate-90 group-data-panel-open/button:rotate-0" aria-hidden="true" />
        <span>{group.label}</span>
        {(!open || group.accounts.length > 1) && <span className={cn("ms-auto tabular-nums", total.negative && "text-destructive")}>{total.text}</span>}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {group.accounts.map((account) => {
          const active = account.id === currentAccountId;
          const balance = balanceDisplay(group.key === "credit", account.balanceCents, format);
          return (
            <Link key={account.id} to={accountRegisterUrl(account.id)} onClick={onNavigate} aria-current={active ? "page" : undefined}
              className={cn("focus-ring flex min-h-9 items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-sm hover:bg-accent active:bg-accent pointer-coarse:min-h-touch",
                active && "bg-accent font-semibold")}>
              <span className="min-w-0 flex-1 wrap-anywhere">{account.name}</span>
              <span className={cn("min-w-0 text-end text-xs tabular-nums wrap-anywhere", balance.negative && "text-destructive")}>{balance.text}</span>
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
