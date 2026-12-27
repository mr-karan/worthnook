import { Navigate } from "react-router";

import { SavedCopy } from "./Offline";
import { ErrorState } from "@/components/states";
import { useSession } from "@/hooks/useSession";
import { SessionPending } from "@/pages/LoginPage";

export function AppEntry() {
  const { session, status } = useSession();
  if (session.kind === "signedIn") return <Navigate to="/overview" replace />;
  if (status.isPending) return <SessionPending />;
  if (status.isError) return (
    <main id="main-content" className="m-auto flex w-full max-w-sm flex-col gap-4 p-4">
      <ErrorState title="Could not reach Worthnook." message={status.error.message} onRetry={() => void status.refetch()} />
      <SavedCopy />
    </main>
  );
  return <Navigate to={status.data.setupRequired ? "/setup" : "/login"} replace />;
}
