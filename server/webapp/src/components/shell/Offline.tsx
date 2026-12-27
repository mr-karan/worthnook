import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CloudOff } from "lucide-react";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { bootstrapQuery, invalidateLedger } from "@/api/ledger";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { recentText } from "@/lib/dates";
import { useReachable } from "@/lib/reach";
import { sendWaiting, unlockWaiting, useWaiting } from "@/lib/waiting";
import { useAction } from "./useAction";

const WaitingDialog = lazy(() => import("./WaitingDialog").then((m) => ({ default: m.WaitingDialog })));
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

const expenses = (count: number) => `${count} ${count === 1 ? "expense" : "expenses"}`;

/** Says when the figures on screen are old, and asks the server again until it answers. Also sends the expenses that waited for it. */
export function OfflineBar() {
  const client = useQueryClient();
  const reachable = useReachable();
  const { username, ids, open } = useWaiting();
  const [listed, setListed] = useState(false);
  const { busy, error, run } = useAction();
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
  useEffect(() => {
    if (!reachable || !open.length) return;
    void sendWaiting(client).then((sent) => { if (sent) toast.add({ title: `${expenses(sent)} sent.`, type: "success" }); });
  }, [client, reachable, open]);

  const refused = open.filter(({ problem }) => problem).length;
  const locked = ids.length > open.length;
  const list = listed && <Suspense fallback={null}><WaitingDialog onClose={() => setListed(false)} /></Suspense>;
  if (reachable && !refused && !locked) return list;
  const readAt = client.getQueryState(bootstrapQuery.queryKey)?.dataUpdatedAt;
  const show = <button type="button" className="focus-ring inline min-h-0! rounded font-semibold underline underline-offset-2" onClick={() => setListed(true)}>
    {reachable ? "Show" : `${expenses(ids.length)} waiting`}
  </button>;
  return <><div role="status" className="flex shrink-0 items-center gap-3 border-be bg-warning-soft px-4 py-2 text-sm text-foreground">
    <CloudOff className="size-4 shrink-0" aria-hidden="true" />
    {reachable
      ? <p className="min-w-0 flex-1"><strong className="font-semibold">{refused ? `${expenses(refused)} could not be sent.` : `${expenses(ids.length)} not sent yet.`}</strong>{error ? ` ${error}` : ""}</p>
      : <p className="min-w-0 flex-1"><strong className="font-semibold">Can’t reach the server.</strong>{readAt ? ` Figures from ${recentText(readAt)}.` : ""} {username ? "You can only log expenses." : "You can’t make changes."}{ids.length > 0 && <> {show}</>}</p>}
    {!reachable ? <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
      : refused ? <Button variant="outline" size="sm" onClick={() => setListed(true)}>Show</Button>
        : <Button variant="outline" size="sm" disabled={busy} onClick={() => run(unlockWaiting)}>Send</Button>}
  </div>{list}</>;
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
