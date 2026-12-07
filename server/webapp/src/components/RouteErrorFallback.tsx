import { useEffect } from "react";
import { useRouteError } from "react-router";

import { ErrorFallback } from "./AppErrorBoundary";
import { recoverFromStaleBuild } from "@/lib/staleBuildRecovery";

export function RouteErrorFallback() {
  const error = useRouteError();
  useEffect(() => {
    const message = error instanceof Error ? error.message : String(error);
    if (/Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError/i.test(message)) {
      void recoverFromStaleBuild();
    }
  }, [error]);
  return <ErrorFallback />;
}
