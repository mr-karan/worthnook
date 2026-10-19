import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import "@fontsource-variable/ibm-plex-sans";

import "./index.css";

import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { Toaster } from "@/components/ui/toast";
import { queryClient } from "@/lib/query";
import { recoverFromStaleBuild } from "@/lib/staleBuildRecovery";
import { SessionProvider } from "@/hooks/useSession";
import { UndoProvider } from "@/undo/UndoProvider";
import { appRoutes } from "./router";

const router = createBrowserRouter(appRoutes, { basename: "/app" });

// A stale route manifest after a deploy fails lazy imports; reload, and the route fallback stays if that fails.
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  void recoverFromStaleBuild();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <Toaster>
            <UndoProvider>
              <RouterProvider router={router} />
            </UndoProvider>
          </Toaster>
        </SessionProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
