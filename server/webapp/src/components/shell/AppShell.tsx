import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Navigate, Outlet, useLocation, useNavigate, useNavigationType } from "react-router";

import { useUsers } from "@/api/users";
import { useIsDesktop } from "@/hooks/useMediaQuery";
import { TopBar } from "./TopBar";
import { MobileBottomBar, MobileTopBar } from "./MobileNav";
import { SideRail } from "./SideRail";
import { CommandPalette } from "./CommandPalette";
import { FirstRunBar } from "./FirstRunBar";
import type { ShellActions } from "./shellActions";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { setSingleKeyShortcutsEnabled, singleKeyShortcutsEnabled } from "./shortcuts";
import { PageHeader } from "@/components/PageHeader";
import { SkipLink } from "@/components/SkipLink";
import { Skeleton } from "@/components/ui/skeleton";
import { OfflineSnapshotBanner } from "./OfflineSnapshotBanner";
import { useSession } from "@/hooks/useSession";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { SessionPending } from "@/pages/LoginPage";

// Loaded on first use, then kept mounted so close animation and dialog lifecycle are unchanged.
const QuickAddDialog = lazy(() => import("./QuickAddDialog").then((m) => ({ default: m.QuickAddDialog })));
const AddAccountDialog = lazy(() => import("@/components/accounts/AddAccountDialog").then((m) => ({ default: m.AddAccountDialog })));
// The assistant carries the AI SDK, so it loads the first time it opens.
const Assistant = lazy(() => import("@/components/assistant/Assistant").then((m) => ({ default: m.Assistant })));

export function AppShell() {
  const { session } = useSession();
  const location = useLocation();
  // A 401 while mounted means the session ended, which login should say; a direct visit without one should not.
  const expired = useRef(false);
  useEffect(() => {
    const mark = () => { expired.current = true; };
    window.addEventListener(UNAUTHORIZED_EVENT, mark);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, mark);
  }, []);
  if (session.kind === "checking") return <SessionPending />;
  if (session.kind === "signedOut") {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}`, expired: expired.current }}
      />
    );
  }
  return <SignedInShell />;
}

/** Overlays whose keys win over single-key shortcuts. A toast is a dialog by role but takes no typing. */
const BLOCKING_OVERLAY = '[data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="alert-dialog-content"]';

function SignedInShell() {
  const isDesktop = useIsDesktop();
  // Subscribing re-renders every money page when the household currency lands (set inside useUsers' queryFn).
  useUsers();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddLine, setQuickAddLine] = useState<string | undefined>(undefined);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const assistantLoaded = useOnceTrue(assistantOpen);
  // Lifted so both entry points drive one dialog outside the dark `.spine`, whose ink it would inherit.
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [singleKeys, setSingleKeys] = useState(singleKeyShortcutsEnabled);
  const quickAddLoaded = useOnceTrue(quickAddOpen);
  const addAccountLoaded = useOnceTrue(addAccountOpen);
  const shellActions = useMemo<ShellActions>(() => ({
    openAddAccount: () => setAddAccountOpen(true),
    openLogExpense: () => setQuickAddOpen(true),
  }), []);
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const canvasRef = useRef<HTMLElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const previousPath = useRef(location.pathname);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || previousPath.current === location.pathname) return;
    canvas.scrollTop = navigationType === "POP" ? scrollPositions.current.get(location.pathname) ?? 0 : 0;
    previousPath.current = location.pathname;
  }, [location.pathname, navigationType]);

  // The installed app's "Log expense" shortcut lands on ?log=1; consume it so a reload does not reopen Log.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("log") !== "1") return;
    setQuickAddOpen(true);
    params.delete("log");
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true });
  }, [location.pathname, location.search, navigate]);

  // Lifted so the top-bar control and shortcuts drive one state.
  useEffect(() => {
    // A pending "g" starts a two-key jump and lapses quickly so a stray g never lies in wait.
    let pendingG = 0;
    const GO: Record<string, string> = {
      o: "/overview",
      p: "/budget",
      a: "/transactions",
    };
    const typing = (t: EventTarget | null): boolean => {
      const el = t instanceof HTMLElement ? t : null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "j") {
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
        setQuickAddOpen(true);
      } else if (e.key === "/") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, singleKeys]);

  // The canvas is the only scroll container; the column is capped so a wide monitor does not stretch a register.
  const content = (
    <main id="main-content" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto outline-none" ref={canvasRef}
      onScroll={(event) => scrollPositions.current.set(location.pathname, event.currentTarget.scrollTop)}>
      <div className="mx-auto flex w-full max-w-[88rem] flex-col gap-8 px-4 py-6 sm:px-10 sm:py-8">
        <Suspense fallback={<RouteFallback />}>
          <Outlet context={shellActions} />
        </Suspense>
      </div>
    </main>
  );

  const assistant = assistantLoaded ? (
    <Suspense fallback={null}>
      <Assistant
        open={assistantOpen}
        onOpenChange={setAssistantOpen}
        onOpenLogExpense={(line) => {
          setQuickAddLine(line);
          setQuickAddOpen(true);
        }}
      />
    </Suspense>
  ) : null;

  return (
    <div className="flex h-[calc(100svh-var(--demo-banner-height,0px))] overflow-hidden bg-background">
      <SkipLink />
      {isDesktop ? (
        <>
          <SideRail onOpenAddAccount={() => setAddAccountOpen(true)} />
          {/* A right-hand panel such as the assistant mounts as the next sibling and
              shrinks this column, which keeps the page's single scroll container. */}
          <div data-slot="shell-column" className="flex min-w-0 flex-1 flex-col">
            <TopBar
              onOpenPalette={() => setPaletteOpen(true)}
              onOpenQuickAdd={() => setQuickAddOpen(true)}
              assistantOpen={assistantOpen}
              onToggleAssistant={() => setAssistantOpen((v) => !v)}
            />
            <OfflineSnapshotBanner />
            {content}
            <FirstRunBar onOpenAddAccount={() => setAddAccountOpen(true)} />
          </div>
          {assistant}
        </>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col">
          <MobileTopBar
            onOpenQuickAdd={() => setQuickAddOpen(true)}
            onOpenPalette={() => setPaletteOpen(true)}
            onOpenAddAccount={() => setAddAccountOpen(true)}
            onOpenAssistant={() => setAssistantOpen(true)}
          />
          <OfflineSnapshotBanner />
          {content}
          <FirstRunBar onOpenAddAccount={() => setAddAccountOpen(true)} />
          <MobileBottomBar />
          {assistant}
        </div>
      )}

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onLog={() => setQuickAddOpen(true)}
        onShortcuts={() => setShortcutsOpen(true)}
      />
      <Suspense fallback={null}>
        {quickAddLoaded ? (
          <QuickAddDialog
            open={quickAddOpen}
            initialLine={quickAddLine}
            onOpenChange={(open) => {
              setQuickAddOpen(open);
              if (!open) setQuickAddLine(undefined);
            }}
          />
        ) : null}
        {addAccountLoaded ? <AddAccountDialog open={addAccountOpen} onOpenChange={setAddAccountOpen} /> : null}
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

function RouteFallback() {
  const { pathname } = useLocation();
  const workflow = pathname === "/budget" ? "plan"
      : pathname === "/transactions" ? "activity" : undefined;
  const title = workflow ? { plan: "Plan", activity: "Activity" }[workflow]
    : ({ "/accounts": "Accounts", "/rules": "Rules", "/settings": "Settings" }[pathname] ?? "Overview");
  return <><PageHeader title={title} workflow={workflow} />
    <div aria-label="Loading page" aria-busy="true" className="flex flex-col gap-4">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  </>;
}
