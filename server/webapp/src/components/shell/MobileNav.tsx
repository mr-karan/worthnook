import { useLayoutEffect, useMemo, useState } from "react";
import { Menu, Plus, Search, Sparkles } from "lucide-react";
import { Link, useLocation } from "react-router";

import { useAccounts } from "@/api/accounts";
import { cn } from "@/lib/utils";
import { useSignedIn } from "@/hooks/useSession";
import { fmtCentsSigned } from "@/lib/money";
import {
  ACCOUNTS_NAV,
  PRIMARY_NAV,
  RULES_NAV,
  SETTINGS_NAV,
  accountRegisterUrl,
  groupAccountsForNav,
  selectedAccountId,
  type NavItem,
} from "./nav";
import { AccountMenu } from "./AccountMenu";
import { ThemeToggle } from "./ThemeToggle";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { WaitingMessagesBadge } from "./WaitingMessagesBadge";

export function MobileTopBar({
  onOpenQuickAdd,
  onOpenPalette,
  onOpenAddAccount,
  onOpenAssistant,
}: {
  onOpenQuickAdd: () => void;
  onOpenPalette: () => void;
  onOpenAddAccount: () => void;
  onOpenAssistant: () => void;
}) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const connected = useSignedIn();
  const accountsQ = useAccounts(connected);
  const accountGroups = useMemo(() => groupAccountsForNav(accountsQ.data ?? []), [accountsQ.data]);
  const currentAccountId = selectedAccountId(location.pathname, location.search);
  const close = () => setOpen(false);
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
      <Link to="/overview" className="focus-ring flex items-center gap-2 rounded-md font-heading text-sm font-semibold">
        <span
          className="grid size-6 place-items-center rounded-md bg-primary text-xs font-bold text-primary-foreground"
          aria-hidden="true"
        >
          W
        </span>
        <span>Worthnook</span>
      </Link>
      <div className="ml-auto flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenPalette}
          aria-label="Search or jump to a page"
        >
          <Search />
        </Button>
        <Button variant="ghost" size="icon" onClick={onOpenAssistant} aria-label="Assistant">
          <Sparkles />
        </Button>
        <Button variant="ghost" size="icon" onClick={onOpenQuickAdd} aria-label="Log expense">
          <Plus />
        </Button>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger
            render={<Button variant="ghost" size="icon" />}
            aria-label="Open workspace menu"
          >
            <Menu />
          </SheetTrigger>
          <SheetContent side="right" className="w-[20rem] max-w-[calc(100%-3rem)]">
            <SheetHeader className="pb-2">
              <SheetTitle>Worthnook</SheetTitle>
            </SheetHeader>
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 pb-4">
              <section className="flex flex-col gap-2" aria-labelledby="mobile-nav-accounts">
                <h3 id="mobile-nav-accounts" className="px-2 py-1 text-xs font-medium text-muted-foreground">
                  Accounts
                </h3>
                <MobileMoreLink item={ACCOUNTS_NAV} onSelect={close} />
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
                    <div className="flex flex-col gap-0.5" key={group.key}>
                      <p className="flex items-center justify-between px-2 text-xs text-muted-foreground">
                        <span>{group.label}</span>
                        <span className="tabular-nums">{fmtCentsSigned(group.totalCents)}</span>
                      </p>
                      {group.accounts.map((account) => {
                        const active = account.id === currentAccountId;
                        return (
                          <Link
                            to={accountRegisterUrl(account.id)}
                            onClick={close}
                            className={cn(
                              "focus-ring flex items-center justify-between gap-3 rounded-md px-2 py-2 text-sm transition-colors hover:bg-accent active:bg-accent",
                              active && "bg-accent font-semibold",
                            )}
                            aria-current={active ? "page" : undefined}
                            key={account.id}
                          >
                            <span className="truncate">{account.name}</span>
                            <span className="shrink-0 tabular-nums">
                              {fmtCentsSigned(account.balanceCents)}
                            </span>
                          </Link>
                        );
                      })}
                    </div>
                  ))
                )}
                <Button
                  variant="ghost"
                  className="justify-start"
                  onClick={() => {
                    close();
                    onOpenAddAccount();
                  }}
                >
                  <Plus data-icon="inline-start" />
                  Add account
                </Button>
              </section>
              <section className="flex flex-col gap-0.5" aria-label="Rules">
                <MobileMoreLink item={RULES_NAV} onSelect={close} />
              </section>
              <section className="flex flex-col gap-0.5" aria-label="Settings">
                <MobileMoreLink item={SETTINGS_NAV} onSelect={close} />
              </section>
            </div>
            <div className="mt-auto flex flex-col gap-2 px-6 pb-6">
              <Separator />
              <div className="flex items-center gap-1">
                <div className="min-w-0 flex-1">
                  <AccountMenu onNavigate={close} />
                </div>
                <ThemeToggle iconOnly />
              </div>
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </header>
  );
}

export function MobileBottomBar() {
  const location = useLocation();
  const currentAccountId = selectedAccountId(location.pathname, location.search);

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-bottom-bar", "");
    return () => document.documentElement.removeAttribute("data-bottom-bar");
  }, []);

  return (
    <nav
      className="grid h-[calc(var(--bottom-bar-height)+env(safe-area-inset-bottom))] shrink-0 grid-cols-3 border-t bg-background pb-[env(safe-area-inset-bottom)]"
      aria-label="Primary"
    >
      {PRIMARY_NAV.map((item) => {
        const Icon = item.icon;
        const active = mobilePrimaryActive(item, location.pathname, currentAccountId);
        return (
          <Link
            key={item.to}
            to={item.to}
            className={cn(
              "focus-ring -outline-offset-2 flex flex-col items-center justify-center gap-1 rounded-md text-[0.6875rem] font-medium text-muted-foreground transition-colors hover:text-foreground active:bg-accent",
              active && "text-primary hover:text-primary",
            )}
            aria-current={active ? "page" : undefined}
          >
            <span className="relative">
              <Icon className="size-5" strokeWidth={active ? 2.2 : 1.7} aria-hidden="true" />
              {item.to === "/transactions" && <WaitingMessagesBadge className="absolute -top-1.5 left-3.5" />}
            </span>
            <span className="whitespace-nowrap">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function mobilePrimaryActive(item: NavItem, pathname: string, accountId: string | null): boolean {
  if (item.to === "/overview") return ["/overview", "/insights", "/bills", "/accounts"].includes(pathname);
  if (item.to === "/transactions") return pathname === item.to && accountId === null;
  if (item.to === "/budget") return pathname === item.to || pathname === "/goals";
  return pathname === item.to;
}

function MobileMoreLink({ item, onSelect }: { item: NavItem; onSelect: () => void }) {
  const Icon = item.icon;
  const location = useLocation();
  const accountId = selectedAccountId(location.pathname, location.search);
  const active = location.pathname === item.to && (item.to !== "/transactions" || accountId === null);
  return (
    <Link
      to={item.to}
      onClick={onSelect}
      className={cn(
        "focus-ring flex items-center gap-2.5 rounded-md px-2 py-2 text-sm transition-colors hover:bg-accent active:bg-accent",
        active && "bg-accent font-semibold",
      )}
      aria-current={active ? "page" : undefined}
    >
      <Icon className="size-4" strokeWidth={1.7} aria-hidden="true" />
      {item.label}
    </Link>
  );
}
