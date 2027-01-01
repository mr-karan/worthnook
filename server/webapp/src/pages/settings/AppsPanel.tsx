import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateLedger } from "@/api/ledger";
import { CopyButton, SaveNow } from "@/components/RecoveryCodes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { api } from "@/lib/api";
import { momentText } from "@/lib/dates";
import { fmtExact } from "@/lib/money";
import { AccessPanel, AccessRow, ExpiryField, readExpiry, shortDate, tokenState, useAccessPanel } from "./AccessPanel";
import { ConfirmButton } from "./ConfirmButton";
import { SettingsField } from "./SettingsField";

type Level = "read" | "change";
/** Each area, and everything an app that may read it sees. Compare these with the replies when an operation shows more. */
const AREAS = {
  transactions: { label: "Transactions", hint: "Each one with its date, amount, payee, notes, tags and place, and which account, category and bill it belongs to." },
  accounts: { label: "Accounts", hint: "Names, balances, last four digits, and the statement and due days of cards." },
  plan: { label: "Plan", hint: "Categories, targets and the money in each. Also all your bank and cash money added up, what you spend in each category, the names of your cards, and what bills and cards you are paying off still need." },
  bills: { label: "Bills", hint: "Each one with its name, payee, amount, dates, notes, account and category." },
  payees: { label: "Payees", hint: "Their names and how often you use them.", readOnly: true },
  reports: { label: "Reports", hint: "Income, investing, and spending by day, category, payee and place, with their names. A total can be a single purchase. Also your saved reports.", readOnly: true },
} as const satisfies Record<string, { label: string; hint: string; readOnly?: true }>;
type Area = keyof typeof AREAS;
type Access = { [A in Area]?: Level };
const areas = Object.entries(AREAS) as [Area, { label: string; hint: string; readOnly?: true }][];

type App = { id: string; name: string; access: Access; paused: boolean; expiresAt: number | null; lastUsedAt: number | null; changesLeft: number };
type Values = Record<string, string | number | null> | null;
type Entry = { id: number; at: number; operation: string | null; rows: { name?: string; before: Values; after: Values }[] };
type Change = Entry & { undone: boolean };
type Undone = { undone: number; kept: (Entry & { code: string; reason: string })[] };
const path = "/api/v1/tokens/apps";
const PAGE = 20;
/** The server's own words name the next step for one undo. Here the reason is enough. */
const WHY: Record<string, string> = { change_superseded: "It was changed again since." };

const count = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;
/** "Create transaction · Grocer" */
function title({ operation, rows }: Entry) {
  const did = operation ? operation[0]!.toUpperCase() + operation.slice(1).replaceAll("_", " ") : "Change";
  const names = [...new Set(rows.flatMap(row => row.name ?? []))].slice(0, 3).join(", ");
  return names ? `${did} · ${names}` : did;
}

function summary(access: Access) {
  const named = (level: Level) => areas.filter(([area]) => access[area] === level).map(([, { label }]) => label.toLowerCase()).join(", ");
  return [["Changes", named("change")], ["Reads", named("read")]].filter(([, names]) => names).map(part => part.join(" "));
}

function AppForm({ app, busy, submit, cancel }: {
  app?: App; busy: boolean; cancel: () => void;
  submit: (input: { name: string; access: Access }, form: FormData) => void | Promise<void>;
}) {
  const [access, setAccess] = useState<Access>(app?.access ?? {});
  const [submitted, setSubmitted] = useState(false);
  const noArea = Object.keys(access).length === 0;
  const id = app?.id ?? "new";
  return <form aria-label={app ? `Edit ${app.name}` : "Add app"} className="flex flex-col gap-4 border-be pbe-3" onSubmit={event => {
    event.preventDefault();
    setSubmitted(true);
    if (noArea) return;
    const form = new FormData(event.currentTarget);
    void submit({ name: String(form.get("name")), access }, form);
  }}>
    <SettingsField id={`${id}-name`} label="App name"><Input required id={`${id}-name`} name="name" defaultValue={app?.name} /></SettingsField>
    {areas.map(([area, { label, hint, readOnly }]) => <SettingsField key={area} id={`${id}-${area}`} label={label} hint={hint}>
      <NativeSelect id={`${id}-${area}`} aria-describedby={`${id}-${area}-help`} value={access[area] ?? ""} onChange={event => {
        const { [area]: _, ...rest } = access;
        setAccess(event.target.value ? { ...rest, [area]: event.target.value as Level } : rest);
      }}>
        <option value="">No access</option>
        <option value="read">Read</option>
        {!readOnly && <option value="change">Read and change</option>}
      </NativeSelect>
    </SettingsField>)}
    {Object.values(access).includes("change") && <p>A change in one area moves figures in others. A new transaction also changes balances, your plan and reports.</p>}
    {!app && <ExpiryField id={`${id}-expiry`} />}
    {submitted && noArea && <FieldError>Choose at least one area.</FieldError>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={busy}>{app ? "Save" : "Create token"}</Button>
      <Button type="button" variant="ghost" onClick={cancel}>Cancel</Button>
    </div>
  </form>;
}

type Panel = Pick<ReturnType<typeof useAccessPanel>, "busy" | "run">;

function AppChanges({ userId, app, busy, undoOne }: { userId: string; app: App; busy: boolean; undoOne: (id: number) => void }) {
  const url = `${path}/${app.id}`;
  const list = useInfiniteQuery({
    queryKey: ["access", userId, url],
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => api.get<{ changes: Change[] }>(`${url}/changes?limit=${PAGE}${pageParam}`, signal),
    getNextPageParam: ({ changes }) => changes.length === PAGE ? `&before=${changes.at(-1)!.id}` : undefined,
    retry: false,
  });
  const changes = list.data?.pages.flatMap(page => page.changes) ?? [];
  return <section aria-label={`What ${app.name} changed`} className="flex flex-col gap-3 border-be pbe-3">
    {list.isPending && <p role="status">Loading…</p>}
    {list.isError && <FieldError role="alert">{list.error.message} <Button variant="link" onClick={() => void list.refetch()}>Retry</Button></FieldError>}
    {list.isSuccess && !changes.length && <p>It has changed nothing.</p>}
    <ul className="flex flex-col gap-2">
      {changes.map(change => {
        const amount = change.rows.map(({ before, after }) => (after ?? before)?.amountCents).find(cents => typeof cents === "number");
        return <li key={change.id} className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-[1_1_13rem] wrap-anywhere">
            <p>{title(change)}{typeof amount === "number" && <> · <span className="whitespace-nowrap tabular-nums">{fmtExact(amount)}</span></>}</p>
            <p className="text-sm text-muted-foreground tabular-nums">{momentText(change.at)}</p>
          </div>
          {change.undone ? <Badge variant="secondary">Undone</Badge> : <Button variant="outline" size="sm" disabled={busy}
            aria-label={`Undo ${title(change)}`} onClick={() => undoOne(change.id)}>Undo</Button>}
        </li>;
      })}
    </ul>
    {list.hasNextPage && <Button variant="ghost" size="sm" className="self-start" disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>Show older</Button>}
  </section>;
}

function AppRow({ userId, app, panel, onRemoved }: { userId: string; app: App; onRemoved: () => void; panel: Panel }) {
  const { busy, run } = panel;
  const client = useQueryClient();
  const [view, setView] = useState<"edit" | "changes" | "remove">();
  const [result, setResult] = useState<Undone>();
  const url = `${path}/${app.id}`;
  const { expired, badge, when } = tokenState(app);
  const writes = !app.paused && !expired;
  const toggle = (next: typeof view) => setView(view === next ? undefined : next);
  const undo = (action: () => Promise<Undone | undefined>) => void run(async () => {
    setResult(undefined);
    try { setResult(await action()); }
    finally { await Promise.all([client.invalidateQueries({ queryKey: ["access", userId, url] }), invalidateLedger(client)]); }
  });
  if (view === "edit") return <AppForm app={app} busy={busy} cancel={() => setView(undefined)}
    submit={input => run(async () => { await api.patch(url, input); setView(undefined); })} />;
  const undoAll = app.changesLeft > 0 && <ConfirmButton variant="outline" className="self-start" disabled={busy}
    title={`Undo ${count(app.changesLeft)} by ${app.name}?`} body="What others changed since stays." action="Undo changes"
    // Paused first, or it could write again while its changes are undone.
    onConfirm={() => undo(async () => {
      if (writes) await api.patch(url, { paused: true });
      return api.post<Undone>(url + "/undo");
    })}>{writes ? "Pause and undo everything" : "Undo everything"}</ConfirmButton>;

  return <>
    <AccessRow title={<>{app.name} {badge}</>} detail={[...summary(app.access), ...when].join(" · ")}>
      <div className="flex flex-wrap gap-2">
        {!expired && <Button variant="outline" size="sm" disabled={busy} aria-label={`${app.paused ? "Resume" : "Pause"} ${app.name}`} onClick={() => void run(() => api.patch(url, { paused: !app.paused }))}>{app.paused ? "Resume" : "Pause"}</Button>}
        <Button variant="outline" size="sm" disabled={busy} aria-label={`Edit ${app.name}`} onClick={() => setView("edit")}>Edit</Button>
        <Button variant="outline" size="sm" aria-label={`What it changed, ${app.name}`} aria-expanded={view === "changes"} onClick={() => toggle("changes")}>What it changed</Button>
        <Button variant="destructive" size="sm" aria-label={`Remove ${app.name}`} aria-expanded={view === "remove"} onClick={() => toggle("remove")}>Remove</Button>
      </div>
    </AccessRow>
    {view === "changes" && undoAll}
    {view === "remove" && <div role="group" aria-label={`Remove ${app.name}`} className="flex flex-col gap-3 rounded-xl bg-muted p-4">
      <p>{app.changesLeft
        ? `${count(app.changesLeft)} by ${app.name} ${app.changesLeft === 1 ? "is" : "are"} not undone. After you remove it, an agent with full access can still undo them, but only one by one.`
        : `Remove ${app.name}? Its token stops working for good.`}</p>
      <div className="flex flex-wrap gap-2">
        {undoAll}
        <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run(async () => { await api.del(url); onRemoved(); })}>{app.changesLeft ? "Remove and keep its changes" : "Remove for good"}</Button>
        <Button variant="ghost" size="sm" onClick={() => setView(undefined)}>Cancel</Button>
      </div>
    </div>}
    {result && <div role="status" className="flex flex-col gap-1">
      <p>{result.undone ? `${count(result.undone)} undone.` : "Nothing was undone."}{result.kept.length > 0 && ` ${count(result.kept.length)} stayed:`}</p>
      {result.kept.length > 0 && <ul className="list-disc ps-5">
        {result.kept.map(change => <li key={change.id}>{title(change)}, {shortDate(change.at)}. {WHY[change.code] ?? change.reason}</li>)}
      </ul>}
    </div>}
    {view === "changes" && <AppChanges userId={userId} app={app} busy={busy}
      undoOne={id => undo(async () => { await api.post("/api/v1/changes/undo", { id }); return undefined; })} />}
  </>;
}

export function AppsPanel({ userId }: { userId: string }) {
  const panel = useAccessPanel<{ apps: App[] }>(userId, path);
  const [adding, setAdding] = useState(false);
  const [issued, setIssued] = useState<{ token: string; app: App }>();
  const { busy, run } = panel;
  return <AccessPanel title="Apps" description="Connect something you or others built. Each app gets its own token and only the access you choose.">
    {issued && <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted p-4">
      <SaveNow />
      <code className="select-all text-sm wrap-anywhere">{issued.token}</code>
      <CopyButton value={issued.token} label="Copy token" />
      <p className="wrap-anywhere">The app sends it as a Bearer token to <code>{window.location.origin}/api/v1</code>.</p>
      <Button variant="outline" size="sm" className="self-start" onClick={() => setIssued(undefined)}>Hide token</Button>
    </div>}
    {panel.data?.apps.map(app => <AppRow key={app.id} userId={userId} app={app} panel={panel} onRemoved={() => { if (issued?.app.id === app.id) setIssued(undefined); }} />)}
    {!issued && (adding ? <AppForm busy={busy} cancel={() => setAdding(false)} submit={(input, form) => run(async () => {
      setIssued(await api.post(path, { ...input, expiresAt: readExpiry(form) }));
      setAdding(false);
    })} /> : <Button className="self-start" disabled={busy} onClick={() => setAdding(true)}>Add app</Button>)}
    {panel.feedback}
  </AccessPanel>;
}
