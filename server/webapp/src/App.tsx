import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";

import { AuthShell } from "@/components/shell/AuthShell";
import { AppEntry } from "@/components/shell/AppEntry";
import { useAuthStatus } from "@/api/auth";
import { LoginPage, SessionPending } from "@/pages/LoginPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { ThemeProvider } from "@/components/shell/ThemeProvider";
import { AppShell, PAGES } from "@/pages/pages";

// Seen once per person, so everyone else's first load does without them.
const SetupPage = lazy(() => import("@/pages/SetupPage").then((module) => ({ default: module.SetupPage })));
const InviteAcceptPage = lazy(() => import("@/pages/SetupPage").then((module) => ({ default: module.InviteAcceptPage })));
const ResetPasswordPage = lazy(() => import("@/pages/ResetPasswordPage").then((module) => ({ default: module.ResetPasswordPage })));

export function App() {
  const { data } = useAuthStatus();
  const demo = data?.demo && data.loggedIn;
  return (
    <ThemeProvider>
      <div className={demo ? "[--demo-banner-height:2.25rem]" : undefined}>
        {demo ? (
          <div className="sticky inset-bs-0 z-banner flex h-9 items-center justify-center bg-money-in-soft px-2 text-center text-xs font-semibold text-foreground">
            Shared demo · Sample data resets nightly
          </div>
        ) : null}
        <Routes>
          <Route element={<AuthShell />}>
            <Route index element={<AppEntry />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="invite/:token?" element={<Suspense fallback={<SessionPending />}><InviteAcceptPage /></Suspense>} />
            <Route path="reset" element={<Suspense fallback={<SessionPending />}><ResetPasswordPage /></Suspense>} />
            <Route path="setup" element={<Suspense fallback={<SessionPending />}><SetupPage /></Suspense>} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
          <Route element={<Suspense fallback={<SessionPending />}><AppShell.Page /></Suspense>}>
            {Object.entries(PAGES).map(([path, { Page }]) => <Route key={path} path={path} element={<Page />} />)}
          </Route>
        </Routes>
      </div>
    </ThemeProvider>
  );
}
