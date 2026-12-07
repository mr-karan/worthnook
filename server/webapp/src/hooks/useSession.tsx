import { useCallback, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { AUTH_STATUS_KEY, authApi, useAuthStatus } from "@/api/auth";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { setActiveCurrencyMetadata } from "@/lib/money";
import type { Owner } from "@/lib/types";

export type SessionState =
  | { kind: "checking" }
  | { kind: "signedIn"; user: Owner }
  | { kind: "signedOut" };

/** The session is what /auth/status says; a 401 anywhere refetches it, and logging out drops every cached ledger read. */
export function useSession() {
  const client = useQueryClient();
  const status = useAuthStatus();

  const resetLedger = useCallback(() => {
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== AUTH_STATUS_KEY[0] });
    client.getMutationCache().clear();
  }, [client]);

  const refreshStatus = useCallback(() => client.invalidateQueries({ queryKey: AUTH_STATUS_KEY }), [client]);

  const logIn = useCallback(async (username: string, password: string) => {
    await authApi.login(username, password);
    resetLedger();
    await refreshStatus();
  }, [resetLedger, refreshStatus]);

  const setUp = useCallback(async (body: { username: string; name: string; password: string }) => {
    await authApi.setup(body);
    resetLedger();
    await refreshStatus();
  }, [resetLedger, refreshStatus]);

  // Only the server can delete an HttpOnly cookie, so a logout that did not reach it fails.
  const logOut = useCallback(async () => {
    await authApi.logout();
    resetLedger();
    await refreshStatus();
  }, [resetLedger, refreshStatus]);

  // Stable per login, so effects keyed on the session run once per sign-in, not once per render.
  const data = status.data;
  const kind = data === undefined ? (status.isError ? "signedOut" : "checking") : data.loggedIn && data.owner ? "signedIn" : "signedOut";
  const username = data?.owner?.username;
  const name = data?.owner?.name;
  const session = useMemo<SessionState>(
    () => (kind === "signedIn" && username !== undefined && name !== undefined ? { kind, user: { username, name } } : { kind: kind === "signedIn" ? "signedOut" : kind }),
    [kind, username, name],
  );
  return { session, status, logIn, setUp, logOut };
}

/** Mounted once: keeps the money formatter on the server's currency and turns a 401 into a status refetch. */
export function SessionSync() {
  const client = useQueryClient();
  const { data } = useAuthStatus();
  useEffect(() => {
    if (data) setActiveCurrencyMetadata(data.currencyCode, data.minorDigits);
  }, [data]);
  useEffect(() => {
    const ended = () => void client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
    window.addEventListener(UNAUTHORIZED_EVENT, ended);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, ended);
  }, [client]);
  return null;
}

export function useAiEnabled(): boolean {
  return useAuthStatus().data?.aiEnabled ?? false;
}
