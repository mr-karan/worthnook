import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { bootstrapQuery } from "@/api/ledger";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { fullDate, iso } from "@/lib/dates";
import { parseUndoRefusal, UndoRefusalLinks } from "@/undo/UndoRefusal";
import { SettingsField } from "./SettingsField";

export function useAccessPanel<T>(userId: string, path: string) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["access", userId, path],
    queryFn: ({ signal }) => api.get<T>(path, signal),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Keep one-time secrets out of both query and mutation caches.
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      await query.refetch();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  const refusal = error ? parseUndoRefusal(error, client.getQueryData(bootstrapQuery.queryKey)) : null;
  const errorMessage = error instanceof Error ? error.message : error ? "Could not save. Try again." : "";
  const feedback = <>
    {query.isPending && <p role="status">Loading…</p>}
    {query.isLoadingError && <FieldError role="alert">{query.error.message} <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></FieldError>}
    {refusal ? (
      <FieldError role="alert" className="flex flex-col gap-1">
        <span>{refusal.summary}</span>
        <UndoRefusalLinks refusal={refusal} />
      </FieldError>
    ) : errorMessage ? <FieldError role="alert">{errorMessage}</FieldError> : null}
  </>;
  return { data: query.data, busy, run, refused: refusal !== null, feedback };
}

export function AccessPanel({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <Card>
    <CardHeader>
      <CardTitle><h2>{title}</h2></CardTitle>
      <CardDescription>{description}</CardDescription>
    </CardHeader>
    <CardContent className="flex min-w-0 flex-col gap-4">{children}</CardContent>
  </Card>;
}

export function AccessRow({ title, detail, children }: { title: ReactNode; detail: string; children?: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 border-be pbe-3">
    <div className="flex min-w-0 flex-[1_1_13rem] flex-col gap-1 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2 font-semibold">{title}</div>
      <p className="text-muted-foreground tabular-nums">{detail}</p>
    </div>
    {children}
  </div>;
}

export const shortDate = (ms: number) => fullDate(iso(new Date(ms)));

/** Whether a token still works, as a badge, and when it ends and was last used. */
export function tokenState(token: { paused: boolean; pausedByRestore?: boolean; expiresAt: number | null; lastUsedAt: number | null }) {
  const expired = token.expiresAt !== null && token.expiresAt <= Date.now();
  const status = expired ? "Expired" : token.paused ? "Paused" : "Active";
  return {
    expired,
    badge: <Badge variant={status === "Active" ? "positive" : "secondary"}>{status}</Badge>,
    when: [...(!expired && token.pausedByRestore ? ["Paused when a backup was restored"] : []), ...(token.expiresAt ? [(expired ? "Expired " : "Expires ") + shortDate(token.expiresAt)] : []),
      token.lastUsedAt ? "Last used " + shortDate(token.lastUsedAt) : "Never used"],
  };
}

export function ExpiryField({ id }: { id: string }) {
  return <details>
    <summary className="focus-ring font-medium">Set an expiry</summary>
    <SettingsField id={id} label="Expiry (local time)">
      <Input id={id} name="expiry" type="datetime-local" className="dark:scheme-dark" />
    </SettingsField>
  </details>;
}

export function readExpiry(input: FormData) {
  const expiry = String(input.get("expiry"));
  return expiry ? new Date(expiry).getTime() : null;
}
