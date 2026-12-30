import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";

import "./index.css";

import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { Toaster } from "@/components/ui/toast";
import { queryClient } from "@/lib/query";
import { keepFocus } from "@/lib/keepFocus";
import { keepInstallOffer } from "@/lib/install";
import { followNewBuilds } from "@/lib/newBuild";
import { recoverFromStaleBuild } from "@/lib/staleBuildRecovery";
import { followKeyboard } from "@/lib/touch";
import { SessionSync } from "@/hooks/useSession";
import { start } from "@/pages/pages";
import { UndoProvider } from "@/undo/UndoProvider";
import { appRoutes } from "./router";

const router = createBrowserRouter(appRoutes, { basename: "/app" });

// A stale route manifest after a deploy fails lazy imports; reload, and the route fallback stays if that fails.
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  void recoverFromStaleBuild();
});

followKeyboard();
keepFocus();
keepInstallOffer();
followNewBuilds({ router, isSaving: () => queryClient.isMutating() > 0 });

// index.html says it is loading until then.
void start(queryClient, window.location).then(() => createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <SessionSync />
        <Toaster>
          <UndoProvider>
            <RouterProvider router={router} />
          </UndoProvider>
        </Toaster>
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
));
