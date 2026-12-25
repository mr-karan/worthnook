import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { api } from "@/lib/api";

export function useAccessPanel<T>(userId: string, path: string) {
  const query = useQuery({
    queryKey: ["access", userId, path],
    queryFn: ({ signal }) => api.get<T>(path, signal),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Keep one-time secrets out of both query and mutation caches.
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await query.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const feedback = <>
    {query.isPending && <p role="status">Loading…</p>}
    {query.isError && <FieldError role="alert">{query.error.message} <Button variant="link" onClick={() => void query.refetch()}>Retry</Button></FieldError>}
    {error && <FieldError role="alert">{error}</FieldError>}
  </>;
  return { data: query.data, busy, run, feedback };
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

export const shortDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });
