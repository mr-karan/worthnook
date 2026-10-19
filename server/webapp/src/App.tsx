import { lazy, Suspense, type ComponentType } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";

import { AuthShell } from "@/components/shell/AuthShell";
import { useAuthStatus } from "@/hooks/useAuthStatus";
import { AppEntry } from "@/components/shell/AppEntry";
import { ConnectPage } from "@/pages/ConnectPage";
import { LoginPage, SessionPending } from "@/pages/LoginPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { SetupPage } from "@/pages/SetupPage";
import { ThemeProvider } from "@/components/shell/ThemeProvider";

function lazyPage<K extends string>(loader: () => Promise<Record<K, ComponentType>>, name: K) {
  return lazy(() => loader().then((module) => ({ default: module[name] })));
}

const AppShell = lazyPage(() => import("@/components/shell/AppShell"), "AppShell");
const AccountsPage = lazyPage(() => import("@/pages/AccountsPage"), "AccountsPage");
const BillsPage = lazyPage(() => import("@/pages/BillsPage"), "BillsPage");
const BudgetPage = lazyPage(() => import("@/pages/BudgetPage"), "BudgetPage");
const ImportPage = lazyPage(() => import("@/pages/ImportPage"), "ImportPage");
const InsightsPage = lazyPage(() => import("@/pages/InsightsPage"), "InsightsPage");
const OverviewPage = lazyPage(() => import("@/pages/OverviewPage"), "OverviewPage");
const RulesPage = lazyPage(() => import("@/pages/RulesPage"), "RulesPage");
const SettingsPage = lazyPage(() => import("@/pages/SettingsPage"), "SettingsPage");
const TransactionsPage = lazyPage(() => import("@/pages/TransactionsPage"), "TransactionsPage");

/** Activity is the page's name, so its address opens the transactions route. */
function ActivityRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: "/transactions", search, hash }} replace />;
}

/** Plan is the page's name, so its address opens the budget route. */
function PlanRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: "/budget", search, hash }} replace />;
}

export function App() {
  const { data } = useAuthStatus();
  return (
    <ThemeProvider>
      <div className={data?.demo ? "[--demo-banner-height:2.25rem]" : undefined}>
        {data?.demo ? (
          <div className="sticky top-0 z-40 flex h-9 items-center justify-center bg-warning px-4 text-center text-sm font-medium text-warning-foreground">
            Demo. Fake data resets every night.
          </div>
        ) : null}
        <Routes>
          <Route path="activity" element={<ActivityRedirect />} />
          <Route path="plan" element={<PlanRedirect />} />
          <Route element={<AuthShell />}>
            <Route index element={<AppEntry />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="connect" element={<ConnectPage />} />
            <Route path="setup" element={<SetupPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
          <Route element={<Suspense fallback={<SessionPending />}><AppShell /></Suspense>}>
            <Route path="overview" element={<OverviewPage />} />
            <Route path="insights" element={<InsightsPage />} />
            <Route path="bills" element={<BillsPage />} />
            <Route path="accounts" element={<AccountsPage />} />
            <Route path="import" element={<ImportPage />} />
            <Route path="transactions" element={<TransactionsPage />} />
            <Route path="budget" element={<BudgetPage />} />
            <Route path="rules" element={<RulesPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Routes>
      </div>
    </ThemeProvider>
  );
}
