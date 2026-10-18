import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  authApi,
  ApiError,
  forgetSnapshots,
  UNAUTHORIZED_EVENT,
} from "@/lib/api";
import type { User } from "@/lib/types";

/**
 * Who is using this browser. "checking" lasts until the server answers.
 * Offline, the last known person stays logged in so cached reads still show;
 * the server decides again on the next request that reaches it.
 */
export type SessionState =
  | { kind: "checking" }
  | { kind: "signedIn"; user: User }
  | { kind: "signedOut" };

interface SessionContextValue {
  session: SessionState;
  logIn: (username: string, password: string) => Promise<void>;
  logOut: () => Promise<void>;
  logOutEverywhere: () => Promise<void>;
}

const USER_STORAGE = "worthnook_session_user";

function isUser(value: unknown): value is User {
  if (typeof value !== "object" || value === null) return false;
  const { id, name, username } = value as Record<string, unknown>;
  return typeof id === "string" && typeof name === "string" && typeof username === "string";
}

function rememberedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return isUser(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function rememberUser(user: User | null): void {
  try {
    if (user) localStorage.setItem(USER_STORAGE, JSON.stringify(user));
    else localStorage.removeItem(USER_STORAGE);
  } catch {
    // Offline start-up is best effort; the session itself is the cookie.
  }
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [session, setSession] = useState<SessionState>({ kind: "checking" });

  const endLocally = useCallback(() => {
    rememberUser(null);
    forgetSnapshots();
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" || query.queryKey[1] !== "status" });
    client.getMutationCache().clear();
    setSession({ kind: "signedOut" });
  }, [client]);

  useEffect(() => {
    let cancelled = false;
    authApi.session().then(
      (user) => {
        if (cancelled) return;
        if (!user) {
          endLocally();
          return;
        }
        rememberUser(user);
        setSession({ kind: "signedIn", user });
      },
      (error: unknown) => {
        if (cancelled) return;
        const offline = error instanceof ApiError && error.status === 0;
        const remembered = offline ? rememberedUser() : null;
        setSession(remembered ? { kind: "signedIn", user: remembered } : { kind: "signedOut" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [endLocally]);

  useEffect(() => {
    window.addEventListener(UNAUTHORIZED_EVENT, endLocally);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, endLocally);
  }, [endLocally]);

  const logIn = useCallback(async (username: string, password: string) => {
    const user = await authApi.login(username, password);
    // A new login may be another person: nothing cached for the last one stays.
    forgetSnapshots();
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" || query.queryKey[1] !== "status" });
    client.getMutationCache().clear();
    rememberUser(user);
    setSession({ kind: "signedIn", user });
  }, [client]);

  // Only the server can delete an HttpOnly cookie, so a logout that did not
  // reach it fails instead of pretending.
  const logOut = useCallback(async () => {
    await authApi.logout();
    endLocally();
  }, [endLocally]);

  const logOutEverywhere = useCallback(async () => {
    await authApi.logoutEverywhere();
    endLocally();
  }, [endLocally]);

  const value = useMemo<SessionContextValue>(
    () => ({ session, logIn, logOut, logOutEverywhere }),
    [session, logIn, logOut, logOutEverywhere],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used within SessionProvider");
  return ctx;
}

export function useSignedIn(): boolean {
  return useSession().session.kind === "signedIn";
}
