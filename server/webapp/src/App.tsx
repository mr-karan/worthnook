import { lazy, Suspense, type ComponentType } from "react";
import { Route, Routes } from "react-router";

import { AuthShell } from "@/components/shell/AuthShell";
import { AppEntry } from "@/components/shell/AppEntry";
import { useAuthStatus } from "@/api/auth";
import { LoginPage, SessionPending } from "@/pages/LoginPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { InviteAcceptPage, SetupPage } from "@/pages/SetupPage";
import { ThemeProvider } from "@/components/shell/ThemeProvider";

function lazyPage<K extends string>(loader: () => Promise<Record<K, ComponentType>>, name: K) {
  return lazy(() => loader().then((module) => ({ default: module[name] })));
}

const AppShell = lazyPage(() => import("@/components/shell/AppShell"), "AppShell");
const AccountsPage = lazyPage(() => import("@/pages/AccountsPage"), "AccountsPage");
const GoalsPage = lazyPage(() => import("@/pages/GoalsPage"), "GoalsPage");
const ReportsPage = lazyPage(() => import("@/pages/ReportsPage"), "ReportsPage");
const BillsPage = lazyPage(() => import("@/pages/BillsPage"), "BillsPage");
const BudgetPage = lazyPage(() => import("@/pages/BudgetPage"), "BudgetPage");
const OverviewPage = lazyPage(() => import("@/pages/OverviewPage"), "OverviewPage");
const SettingsPage = lazyPage(() => import("@/pages/SettingsPage"), "SettingsPage");
const TransactionsPage = lazyPage(() => import("@/pages/TransactionsPage"), "TransactionsPage");

export function App() {
  const { data } = useAuthStatus();
  const demo = data?.demo && data.loggedIn;
  return (
    <ThemeProvider>
      <div className={demo ? "[--demo-banner-height:2.25rem]" : undefined}>
        {demo ? (
          <div className="sticky inset-bs-0 z-40 flex h-9 items-center justify-center bg-money-in-soft px-2 text-center text-xs font-semibold text-foreground">
            Shared demo · Sample data resets nightly
          </div>
        ) : null}
        <Routes>
          <Route element={<AuthShell />}>
            <Route index element={<AppEntry />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="invite/:token" element={<InviteAcceptPage />} />
            <Route path="setup" element={<SetupPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
          <Route element={<Suspense fallback={<SessionPending />}><AppShell /></Suspense>}>
            <Route path="overview" element={<OverviewPage />} />
            <Route path="budget" element={<BudgetPage />} />
            <Route path="transactions" element={<TransactionsPage />} />
            <Route path="goals" element={<GoalsPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="bills" element={<BillsPage />} />
            <Route path="accounts" element={<AccountsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Routes>
      </div>
    </ThemeProvider>
  );
}
