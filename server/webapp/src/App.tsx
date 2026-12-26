import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";

import { AuthShell } from "@/components/shell/AuthShell";
import { AppEntry } from "@/components/shell/AppEntry";
import { useAuthStatus } from "@/api/auth";
import { LoginPage, SessionPending } from "@/pages/LoginPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { InviteAcceptPage, SetupPage } from "@/pages/SetupPage";
import { ThemeProvider } from "@/components/shell/ThemeProvider";
import { PAGES } from "@/pages/pages";

const AppShell = lazy(() => import("@/components/shell/AppShell").then((module) => ({ default: module.AppShell })));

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
            {Object.entries(PAGES).map(([path, { Page }]) => <Route key={path} path={path} element={<Page />} />)}
          </Route>
        </Routes>
      </div>
    </ThemeProvider>
  );
}
