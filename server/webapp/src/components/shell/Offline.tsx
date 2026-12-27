import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CloudOff } from "lucide-react";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { bootstrapQuery, invalidateLedger } from "@/api/ledger";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { recentText } from "@/lib/dates";
import { useReachable } from "@/lib/reach";

const copies = () => import("@/lib/offlineCopy");
const RETRY_MS = 15_000;
const KEEP_AFTER_MS = 1500;

/** Offers the figures kept on this device. Shows nothing if there are none. */
export function SavedCopy({ after = 0 }: { after?: number }) {
  const client = useQueryClient();
  const [date, setDate] = useState<number>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let shown = true;
    const timer = window.setTimeout(() => {
      void copies().then(({ copyDate }) => copyDate()).then((at) => { if (shown) setDate(at); }, () => undefined);
    }, after);
    return () => { shown = false; window.clearTimeout(timer); };
  }, [after]);
  if (date === undefined) return null;
  async function open() {
    setBusy(true);
    setError("");
    try {
      await (await copies()).openCopy(client);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The saved copy could not be opened.");
      setBusy(false);
    }
  }
  return <div className="flex flex-col items-start gap-2">
    <Button size="lg" className="w-full" disabled={busy} onClick={() => void open()}>Open figures from {recentText(date)}</Button>
    {error && <FieldError role="alert">{error}</FieldError>}
  </div>;
}

/** Says when the figures on screen are old, and asks the server again until it answers. */
export function OfflineBar() {
  const client = useQueryClient();
  const reachable = useReachable();
  const retry = useCallback(() => void client.refetchQueries({ queryKey: AUTH_STATUS_KEY }), [client]);
  useEffect(() => {
    if (reachable) return;
    const timer = window.setInterval(() => { if (!document.hidden) retry(); }, RETRY_MS);
    window.addEventListener("online", retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", retry);
      // The server is back.
      void invalidateLedger(client);
    };
  }, [client, reachable, retry]);
  if (reachable) return null;
  const readAt = client.getQueryState(bootstrapQuery.queryKey)?.dataUpdatedAt;
  return <div role="status" className="flex shrink-0 items-center gap-3 border-be bg-warning-soft px-4 py-2 text-sm text-foreground">
    <CloudOff className="size-4 shrink-0" aria-hidden="true" />
    <p className="min-w-0 flex-1"><strong className="font-semibold">Can’t reach the server.</strong>{readAt ? ` Figures from ${recentText(readAt)}.` : ""} You can’t make changes.</p>
    <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
  </div>;
}

/** Renews the copy on this device once new figures have settled. Does nothing unless the person turned it on. */
export function KeepCopy() {
  const client = useQueryClient();
  const reachable = useReachable();
  useEffect(() => {
    if (!reachable || typeof caches === "undefined") return;
    let timer: number | undefined;
    const keep = () => void caches.has("worthnook-offline")
      .then(async (on) => { if (on) await (await copies()).keepCopy(client); }).catch(() => undefined);
    const stop = client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(keep, KEEP_AFTER_MS);
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, [client, reachable]);
  return null;
}
