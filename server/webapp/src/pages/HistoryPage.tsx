import { useEffect, useMemo, useRef, useState } from "react";

import { useAccounts } from "@/api/accounts";
import { type Change, useChanges, useUndoChange } from "@/api/changes";
import { namedCategories, useBootstrap } from "@/api/ledger";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { recentText } from "@/lib/dates";
import { parseUndoRefusal, UndoRefusalLinks } from "@/undo/UndoRefusal";
import { changeLines, type Names, operationText } from "./history/changeText";

export function HistoryPage() {
  const list = useChanges();
  const launch = useBootstrap();
  const accounts = useAccounts();
  const changes = useMemo(() => list.data?.pages.flatMap((page) => page.changes) ?? [], [list.data]);
  const names = useMemo<Names>(() => {
    // Oldest first, so the newest name a deleted one had wins, and a current name wins over that.
    const past = (table: string) => changes.flatMap(({ rows }) => rows).reverse()
      .flatMap((row): [string, string][] => row.table === table && row.name ? [[String(row.key.id), row.name]] : []);
    return {
      categories: new Map([...past("categories"), ...namedCategories(launch.data).map(({ id, name }): [string, string] => [id, name])]),
      accounts: new Map([...past("accounts"), ...(accounts.data ?? launch.data?.accounts)?.map(({ id, name }): [string, string] => [id, name]) ?? []]),
    };
  }, [accounts.data, launch.data, changes]);
  return <>
    <PageHeader title="History" />
    <Card className="max-w-240">
      <CardContent className="flex flex-col gap-4">
        {list.isPending ? <Skeleton role="status" aria-label="Loading history" className="h-48 w-full" /> : null}
        {list.isLoadingError ? <ErrorState title="Could not load the history." message={list.error.message} onRetry={() => void list.refetch()} /> : null}
        {list.isSuccess && !changes.length ? <EmptyState title="Nothing has changed yet." /> : null}
        {changes.length ? <ul className="flex flex-col">
          {changes.map((change) => <ChangeRow key={change.id} change={change} names={names} />)}
        </ul> : null}
        {list.hasNextPage ? <Button variant="outline" size="sm" className="self-start" disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? "Loading…" : "Show older"}</Button> : null}
      </CardContent>
    </Card>
  </>;
}

/** Keeps a minus sign on the same line as its amount. */
const joinMinus = (line: string) => line.replace(/-(?=\p{Sc}|\p{Lu}{2,}\s)/gu, "-\u2060");

function ChangeRow({ change, names }: { change: Change; names: Names }) {
  const undo = useUndoChange();
  const { data: launch } = useBootstrap();
  const [open, setOpen] = useState(false);
  const what = operationText(change.operation);
  const lines = changeLines(change, names);
  const shown = open ? lines : lines.slice(0, 2);
  const refusal = undo.error ? parseUndoRefusal(undo.error, launch) : null;
  const id = `change-${change.id}`;
  const refused = useRef<HTMLDivElement>(null);
  useEffect(() => { if (undo.error) refused.current?.scrollIntoView({ block: "nearest" }); }, [undo.error]);
  return <li className="flex flex-col gap-2 border-b py-3 first:pt-0 last:border-b-0 last:pb-0">
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div id={id} tabIndex={-1} className="focus-ring flex min-w-0 flex-[1_1_13rem] flex-col gap-1 rounded-sm wrap-anywhere">
        <h2 className="text-sm font-semibold">{what}</h2>
        {shown.map((line, index) => <p key={index} className="text-sm tabular-nums">{joinMinus(line)}</p>)}
        {lines.length > 2 ? <Button variant="link" size="inline" className="self-start" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show more"}
        </Button> : null}
        <p className="text-sm text-muted-foreground tabular-nums">{[change.actor, recentText(change.at)].filter(Boolean).join(" · ")}</p>
      </div>
      {change.undone ? <Badge variant="secondary">Undone</Badge> : <Button variant="outline" size="sm" disabled={undo.isPending}
        aria-label={["Undo", what, lines[0]].filter(Boolean).join(": ")} onClick={() => undo.mutate(change.id, {
          onSuccess: () => {
            toast.add({ title: `Undid: ${what}`, type: "success" });
            // The button is about to go, and the keyboard would lose its place.
            document.getElementById(id)?.focus();
          },
        })}>{undo.isPending ? "Undoing…" : "Undo"}</Button>}
    </div>
    {undo.error ? <FieldError ref={refused} role="alert" className="flex flex-col gap-1">
      <span>{refusal?.summary ?? undo.error.message}</span>
      {refusal ? <UndoRefusalLinks refusal={refusal} /> : null}
    </FieldError> : null}
  </li>;
}
