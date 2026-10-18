import { Navigate } from "react-router";

import { ErrorState } from "@/components/states";
import { useAuthStatus } from "@/hooks/useAuthStatus";
import { useSession } from "@/hooks/useSession";
import { SessionPending } from "@/pages/LoginPage";

export function AppEntry() {
  const { session } = useSession();
  const status = useAuthStatus();
  if (session.kind === "signedIn") return <Navigate to="/overview" replace />;
  if (session.kind === "checking" || status.isPending) return <SessionPending />;
  if (status.isError) return (
    <main id="main-content" className="m-auto w-full max-w-sm p-4">
      <ErrorState title="Could not reach Worthnook." message={status.error.message} onRetry={() => void status.refetch()} />
    </main>
  );
  return <Navigate to={status.data.setupRequired ? "/setup" : "/login"} replace />;
}
