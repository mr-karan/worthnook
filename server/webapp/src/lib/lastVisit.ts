import type { QueryClient } from "@tanstack/react-query";

import { authStatusQuery } from "@/api/auth";
import type { AuthStatus } from "./types";

// index.html reads this too.
const KEY = "worthnook_last_visit";

const who = (status: AuthStatus | undefined) => status?.loggedIn ? [status.user?.username, status.owner?.username].join("\n") : undefined;

/** Keeps what Overview shows for the next opening, if all of it came from the server for the person signed in. */
export function keepLastVisit(client: QueryClient) {
  const status = client.getQueryState(authStatusQuery.queryKey);
  const shown = client.getQueryCache().findAll({ type: "active" }).map((query) => query.state);
  const root = document.getElementById("root");
  if (!root || !who(status?.data) || location.pathname !== "/app/overview" || location.search || root.querySelector('[aria-busy="true"]')
    || shown.some((state) => state.status !== "success" || state.fetchStatus !== "idle")) return;
  try {
    const forgotten: unknown = JSON.parse(localStorage.getItem(KEY) ?? "0");
    // Another tab signed out after this one last heard who is signed in.
    if (typeof forgotten === "number" && forgotten >= status!.dataUpdatedAt) return;
    localStorage.setItem(KEY, JSON.stringify({
      who: who(status!.data), at: Math.min(...shown.map((state) => state.dataUpdatedAt)), width: innerWidth,
      build: document.querySelector<HTMLScriptElement>("script[type=module]")?.src, html: root.innerHTML,
    }));
  } catch { /* Storage is full or blocked: the next opening waits for the server. */ }
}

/** After a change the copy is out of date; after a sign-out no open tab may save it again. */
export function forgetLastVisit(signedOut = false) {
  try {
    if (signedOut) localStorage.setItem(KEY, String(Date.now()));
    else if (localStorage.getItem(KEY)?.startsWith("{")) localStorage.removeItem(KEY);
  } catch { /* Nothing was saved. */ }
}

/** Resolves when the copy on screen may be replaced, at once if there is none. One that belongs to someone else goes immediately. */
export async function lastVisitDone(status: Promise<AuthStatus>, figures: Promise<unknown>) {
  const copy = document.querySelector<HTMLElement>("[data-last-visit]");
  if (!copy) return;
  const owner = status.then((answer) => {
    if (who(answer) === copy.dataset.lastVisit) return figures;
    forgetLastVisit(true);
    copy.remove();
  });
  await owner.catch(() => undefined);
}
