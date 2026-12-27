import { useCallback, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { AUTH_STATUS_KEY, authApi, authStatusQuery, useAuthStatus } from "@/api/auth";
import { invalidateLedger, ledgerRefreshes } from "@/api/ledger";
import { passkeyLogin } from "@/api/passkeys";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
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

  async function refreshAfter<T>(request: Promise<T>) {
    const result = await request;
    resetLedger();
    await refreshStatus();
    return result;
  }

  const logIn = (username: string, password: string) => refreshAfter(authApi.login(username, password));
  const recover = (username: string, code: string) => refreshAfter(authApi.recover(username, code));
  const logInWithPasskey = () => refreshAfter(passkeyLogin());
  const setUp = (body: { username: string; name: string; password: string }, invite?: string) =>
    refreshAfter(authApi.setup(body, invite));
  const logOut = () => refreshAfter(authApi.logout());

  // Stable per login, so effects keyed on the session run once per sign-in, not once per render.
  const data = status.data;
  const user = data?.user ?? data?.owner;
  const kind = data === undefined ? (status.isError ? "signedOut" : "checking") : data.loggedIn && user ? "signedIn" : "signedOut";
  const username = user?.username;
  const name = user?.name;
  const session = useMemo<SessionState>(
    () => (kind === "signedIn" && username !== undefined && name !== undefined ? { kind, user: { username, name } } : { kind: kind === "signedIn" ? "signedOut" : kind }),
    [kind, username, name],
  );
  return { session, status, logIn, logInWithPasskey, recover, setUp, logOut };
}

/** Mounted once: turns a 401 into a status refetch and refreshes the ledger after a change elsewhere. */
export function SessionSync() {
  const client = useQueryClient();
  const { data } = useAuthStatus();
  useEffect(() => {
    // The first reads are sent before the status is known, so a signed-out visitor's are refused too.
    const ended = () => { if (client.getQueryData(authStatusQuery.queryKey)?.loggedIn !== false) void client.invalidateQueries({ queryKey: AUTH_STATUS_KEY }); };
    window.addEventListener(UNAUTHORIZED_EVENT, ended);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, ended);
  }, [client]);
  // A copy of the figures outlives the page, so it goes when the person does. An unreachable server says nothing about that.
  const username = data?.loggedIn ? data.user?.username ?? data.owner?.username : undefined;
  useEffect(() => {
    if (!data || typeof caches === "undefined") return;
    void caches.has("worthnook-offline").then(async (on) => { if (on) await (await import("@/lib/offlineCopy")).forgetUnless(username); }).catch(() => undefined);
  }, [data, username]);
  useEffect(() => {
    if (!data?.loggedIn || typeof EventSource === "undefined") return;
    let stream: EventSource | undefined;
    let timer: number | undefined;
    let retry: number | undefined;
    let retryAt = 0;
    let reconnect = false;
    let refreshesAtEvent = 0;
    function refresh() {
      refreshesAtEvent = ledgerRefreshes;
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        // The server announces this tab's own write too, just before the reply that starts its refresh.
        if (ledgerRefreshes === refreshesAtEvent) void invalidateLedger(client);
      }, 150);
    }
    function close() {
      window.clearTimeout(timer);
      timer = undefined;
      window.clearTimeout(retry);
      retry = undefined;
      stream?.close();
      stream = undefined;
    }
    function connect() {
      if (document.hidden) return close();
      if (stream || retry !== undefined) return;
      const delay = retryAt - Date.now();
      if (delay > 0) {
        retry = window.setTimeout(() => {
          retry = undefined;
          connect();
        }, delay);
        return;
      }
      const source = new EventSource("/api/v1/events");
      stream = source;
      source.addEventListener("ledger", refresh);
      source.addEventListener("ready", () => {
        if (reconnect) refresh();
        reconnect = true;
      });
      source.addEventListener("error", () => {
        // Chrome retries a broken stream itself, but stops after an HTTP error.
        if (stream !== source || source.readyState !== EventSource.CLOSED) return;
        stream = undefined;
        reconnect = true;
        retryAt = Date.now() + 60_000;
        connect();
      });
    }
    function visibilityChanged() {
      connect();
      if (!document.hidden) refresh();
    }
    connect();
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      document.removeEventListener("visibilitychange", visibilityChanged);
      close();
    };
  }, [client, data?.loggedIn]);
  return null;
}

export function useAiEnabled(): boolean {
  return useAuthStatus().data?.aiEnabled ?? false;
}
