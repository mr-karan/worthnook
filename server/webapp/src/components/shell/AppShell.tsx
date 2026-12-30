import { lazy, startTransition, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Navigate, Outlet, useLocation, useNavigate, useNavigationType } from "react-router";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";

import { LEDGER } from "@/api/ledger";
import { useIsDesktop, useMediaQuery } from "@/hooks/useMediaQuery";
import { TopBar } from "./TopBar";
import { KeepNotified } from "./KeepNotified";
import { KeepCopy, OfflineBar } from "./Offline";
import { MobileBottomBar, MobileTopBar } from "./MobileNav";
import { OutOfDate } from "./OutOfDate";
import { PullToRefresh } from "./PullToRefresh";
import { SideRail } from "./SideRail";
import type { ShellActions } from "./shellActions";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { setSingleKeyShortcutsEnabled, singleKeyShortcutsEnabled } from "./shortcuts";
import { PageHeader } from "@/components/PageHeader";
import { SkipLink } from "@/components/SkipLink";
import { Skeleton } from "@/components/ui/skeleton";
import { useAiEnabled, useSession } from "@/hooks/useSession";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { SessionPending } from "@/pages/LoginPage";
import { PAGES, warm } from "@/pages/pages";

const QuickAddDialog = lazy(() => import("./QuickAddDialog").then((m) => ({ default: m.QuickAddDialog })));
const AccountDialog = lazy(() => import("@/components/accounts/AccountDialog").then((m) => ({ default: m.AccountDialog })));
const Assistant = lazy(() => import("@/components/assistant/Assistant").then((m) => ({ default: m.Assistant })));

export function AppShell() {
  const { session } = useSession();
  const location = useLocation();
  // A 401 while signed in means the session ended, which login should say; a direct visit without one should not.
  const expired = useRef(false);
  const signedIn = session.kind === "signedIn";
  useEffect(() => {
    if (!signedIn) return;
    const mark = () => { expired.current = true; };
    window.addEventListener(UNAUTHORIZED_EVENT, mark);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, mark);
  }, [signedIn]);
  if (session.kind === "checking") return <SessionPending />;
  if (session.kind === "signedOut") {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}`, expired: expired.current }}
      />
    );
  }
  return <SignedInShell />;
}

/** Once the page on screen has its figures, loads the months beside it and the other pages, so the next click needs no network. */
function WarmPages() {
  const client = useQueryClient();
  const { pathname, search } = useLocation();
  const reading = useIsFetching({ queryKey: [LEDGER], type: "active" }) > 0;
  useEffect(() => {
    if (reading || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    let stopped = false;
    const timer = window.setTimeout(async () => {
      await warm(client, { pathname, search }, "beside");
      for (const path of Object.keys(PAGES)) {
        if (stopped) return;
        await warm(client, { pathname: path, search: "" });
      }
    }, 100);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [client, pathname, reading, search]);
  return null;
}

/** A toast has role dialog but takes no typing, so it is not a blocking overlay. */
const BLOCKING_OVERLAY = '[data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="alert-dialog-content"]';

/** About the height a laptop has at 400% zoom, where bars that stay would take half the screen. */
const SHORT = "(max-height: 20rem)";

function SignedInShell() {
  const isDesktop = useIsDesktop();
  const barsScroll = useMediaQuery(SHORT) && !isDesktop;
  const aiEnabled = useAiEnabled();
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const assistantLoaded = useOnceTrue(assistantOpen);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [singleKeys, setSingleKeys] = useState(singleKeyShortcutsEnabled);
  const quickAddLoaded = useOnceTrue(quickAddOpen);
  const addAccountLoaded = useOnceTrue(addAccountOpen);
  const shellActions = useMemo<ShellActions>(() => ({
    openAddAccount: () => setAddAccountOpen(true),
    // Without a transition React commits the empty fallback, then holds the loaded dialog back for 300 ms.
    openLogExpense: () => startTransition(() => setQuickAddOpen(true)),
  }), []);
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const client = useQueryClient();
  // Pointing at, pressing or focusing a link starts its page before the click.
  const warmLink = ({ target }: { target: EventTarget }) => {
    const link = target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link) void warm(client, link);
  };
  const canvasRef = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const previousPath = useRef(location.pathname);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || previousPath.current === location.pathname) return;
    canvas.scrollTop = navigationType === "POP" ? scrollPositions.current.get(location.pathname) ?? 0 : 0;
    previousPath.current = location.pathname;
  }, [location.pathname, navigationType]);
  // The browser reads out the first page itself.
  const [firstPath, setFirstPath] = useState<string | null>(location.pathname);
  if (firstPath !== null && firstPath !== location.pathname) setFirstPath(null);

  // The installed app's "Log expense" shortcut lands on ?log=1; consume it so a reload does not reopen Log.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("log") !== "1") return;
    shellActions.openLogExpense();
    params.delete("log");
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true });
  }, [location.pathname, location.search, navigate, shellActions]);

  useEffect(() => {
    let pendingG = 0;
    const GO: Record<string, string> = {
      o: "/overview",
      p: "/budget",
      a: "/transactions",
      b: "/bills",
      g: "/goals",
      r: "/reports",
      h: "/history",
    };
    const typing = (t: EventTarget | null): boolean => {
      const el = t instanceof HTMLElement ? t : null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };
    const onKey = (e: KeyboardEvent) => {
      if (aiEnabled && (e.metaKey || e.ctrlKey) && e.key === "j") {
        e.preventDefault();
        setAssistantOpen((v) => !v);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (!singleKeys) return;
      if (document.querySelector(BLOCKING_OVERLAY)) return;

      if (pendingG && Date.now() - pendingG < 1200) {
        const dest = GO[e.key.toLowerCase()];
        pendingG = 0;
        if (dest) {
          e.preventDefault();
          navigate(dest);
        }
        return;
      }
      if (e.key === "g") {
        pendingG = Date.now();
        return;
      }
      if (e.key === "n") {
        e.preventDefault();
        shellActions.openLogExpense();
      } else if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, shellActions, singleKeys, aiEnabled]);

  const content = (
    <main id="main-content" tabIndex={-1} className="relative min-w-0 flex-auto">
      <div className="@container/page mx-auto flex w-full max-w-[82rem] flex-col gap-page-gap px-page-side pbs-page-top pbe-12">
        <OutOfDate />
        <Suspense fallback={<RouteFallback />}>
          <Outlet context={shellActions} />
        </Suspense>
      </div>
    </main>
  );

  const actions = (
    <TopBar onOpenQuickAdd={isDesktop ? shellActions.openLogExpense : undefined} assistantOpen={assistantOpen}
      onToggleAssistant={aiEnabled ? () => setAssistantOpen((value) => !value) : undefined} />
  );

  const topBar = isDesktop ? null : (
    <MobileTopBar onOpenAddAccount={shellActions.openAddAccount} onShortcuts={() => setShortcutsOpen(true)}>{actions}</MobileTopBar>
  );
  const bottomBar = isDesktop ? null : <MobileBottomBar onLogExpense={shellActions.openLogExpense} scrolls={barsScroll} />;

  return (
    <div className="relative flex h-[calc(100dvh-var(--demo-banner-height,0px))] flex-col overflow-clip bg-background pr-[env(safe-area-inset-right,0px)] pl-[env(safe-area-inset-left,0px)] lg:flex-row"
      onPointerOver={warmLink} onPointerDown={warmLink} onFocus={warmLink}>
      <WarmPages />
      <KeepCopy />
      <KeepNotified />
      <SkipLink />
      <p role="status" aria-live="polite" className="sr-only">{firstPath === null ? `${pageTitle(location.pathname)} page` : null}</p>
      {isDesktop
        ? <SideRail onOpenAddAccount={shellActions.openAddAccount} onShortcuts={() => setShortcutsOpen(true)}>{actions}</SideRail>
        : barsScroll ? null : topBar}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <OfflineBar />
        <PullToRefresh page={canvasRef} />
        <div ref={canvasRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable]"
          onScroll={(event) => scrollPositions.current.set(location.pathname, event.currentTarget.scrollTop)}>
          {barsScroll ? topBar : null}
          {content}
          {barsScroll ? bottomBar : null}
        </div>
      </div>
      {barsScroll ? null : bottomBar}
      {assistantLoaded && aiEnabled && <Suspense fallback={null}>
        <Assistant open={assistantOpen} onOpenChange={setAssistantOpen} />
      </Suspense>}

      <Suspense fallback={null}>
        {quickAddLoaded ? (
          <QuickAddDialog open={quickAddOpen} onOpenChange={setQuickAddOpen} />
        ) : null}
        {addAccountLoaded ? <AccountDialog account={null} open={addAccountOpen} onOpenChange={setAddAccountOpen} /> : null}
      </Suspense>
      <ShortcutsDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        singleKeys={singleKeys}
        onSingleKeysChange={(enabled) => {
          setSingleKeys(enabled);
          setSingleKeyShortcutsEnabled(enabled);
        }}
      />
    </div>
  );
}

function useOnceTrue(value: boolean): boolean {
  const [seen, setSeen] = useState(value);
  if (value && !seen) setSeen(true);
  return seen || value;
}

function pageTitle(pathname: string): string {
  return { "/goals": "Goals", "/reports": "Reports", "/budget": "Plan", "/transactions": "Activity", "/bills": "Bills", "/accounts": "Accounts", "/settings": "Settings", "/import": "Import", "/history": "History" }[pathname] ?? "Overview";
}

function RouteFallback() {
  return <><PageHeader title={pageTitle(useLocation().pathname)} />
    <div aria-label="Loading page" aria-busy="true" className="flex flex-col gap-4">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  </>;
}
