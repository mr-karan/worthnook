import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import "@fontsource-variable/ibm-plex-sans";

// The only stylesheet in the app; everything else is a utility class or a component.
import "./index.css";

import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { Toaster } from "@/components/ui/toast";
import { queryClient } from "@/lib/query";
import { recoverFromStaleBuild } from "@/lib/staleBuildRecovery";
import { SessionProvider } from "@/hooks/useSession";
import { UndoProvider } from "@/undo/UndoProvider";
import { appRoutes } from "./router";

const router = createBrowserRouter(appRoutes, { basename: "/app" });

// A stale route manifest can fail a lazy import after deployment. Recover
// before rendering it; the route fallback remains visible if reload fails.
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  void recoverFromStaleBuild();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          {/* The Toaster wraps the router so a confirmation from any route has somewhere to land. */}
          <Toaster>
            {/* Above the router so an inverse always has a live mutation hook. */}
            <UndoProvider>
              <RouterProvider router={router} />
            </UndoProvider>
          </Toaster>
        </SessionProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
