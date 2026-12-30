import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useAccounts } from "@/api/accounts";
import { invalidateLedger } from "@/api/ledger";
import { AmountPreview } from "@/components/AmountPreview";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { api } from "@/lib/api";
import { currencySymbol, fmtExact, currencyMinorDigits, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import type { HouseholdUser } from "@/lib/types";
import { useUndo } from "@/undo/UndoProvider";
import { AccessRow, tokenState, useAccessPanel } from "./AccessPanel";
import { ConfirmButton } from "./ConfirmButton";
import { SettingsField } from "./SettingsField";

export type ExpenseToken = {
  id: string; name: string; userId: string; person: string; accountIds: string[]; maxAmountCents: number;
  paused: boolean; pausedByRestore?: boolean; expiresAt: number | null; lastUsedAt: number | null; addedToday: number;
};
export const expensesPath = "/api/v1/tokens/expenses";
const expenses = (count: number) => `${count} ${count === 1 ? "expense" : "expenses"}`;

/** The first account is the one used when the agent names none. */
export function readExpenseFields(input: FormData) {
  const usual = String(input.get("usual"));
  const chosen = input.getAll("account").map(String);
  if (!chosen.length) throw new Error("Choose at least one account.");
  const max = readMajorUnits(String(input.get("max")));
  if (!max.ok) throw new Error(max.error === "empty" ? "Enter the largest expense it may add." : majorUnitErrorText(max.error, currencyMinorDigits()));
  return { accountIds: [usual, ...chosen.filter(id => id !== usual)], maxAmountCents: max.minor };
}

/** What an access may use. Without a token it is for a new one, and also asks who it acts for. */
export function ExpenseFields({ userId, token }: { userId: string; token?: ExpenseToken }) {
  const { data, feedback } = useAccessPanel<{ members: HouseholdUser[] }>(userId, "/api/v1/auth/members");
  const accounts = (useAccounts().data ?? []).filter(account => !account.archived);
  const id = useId();
  const [chosen, setChosen] = useState(token?.accountIds ?? []);
  const [max, setMax] = useState(token ? formatMajorUnits(token.maxAmountCents) : "");
  const [usual, setUsual] = useState(token?.accountIds[0] ?? "");
  const open = accounts.filter(account => chosen.includes(account.id));
  return <>
    {!token && <SettingsField id={`${id}-person`} label="For">
      <NativeSelect id={`${id}-person`} name="userId" defaultValue={userId} key={data ? "ready" : "loading"}>
        {data?.members.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </NativeSelect>
      {feedback}
    </SettingsField>}
    <SettingsField id={`${id}-accounts`} label="Accounts" staticLabel>
      <div role="group" aria-labelledby={`${id}-accounts-label`} className="flex flex-col gap-3 md:pt-2">
        {accounts.map(account => <label key={account.id} className="flex items-center gap-3">
          <Checkbox name="account" value={account.id} checked={chosen.includes(account.id)}
            onCheckedChange={on => setChosen(on ? [...chosen, account.id] : chosen.filter(other => other !== account.id))} />
          <span className="min-w-0 wrap-anywhere">{account.name}</span>
        </label>)}
      </div>
    </SettingsField>
    {open.length > 0 && <SettingsField id={`${id}-usual`} label="Usual account" hint="Used when the agent names none.">
      <NativeSelect id={`${id}-usual`} name="usual" value={open.some(account => account.id === usual) ? usual : open[0]!.id} onChange={event => setUsual(event.target.value)}>
        {open.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
      </NativeSelect>
    </SettingsField>}
    <SettingsField id={`${id}-max`} label={`Largest expense (${currencySymbol()})`}>
      <Input id={`${id}-max`} name="max" required inputMode="decimal" className="tabular-nums" value={max} onChange={event => setMax(event.target.value)} />
      <AmountPreview value={max} />
    </SettingsField>
  </>;
}

export function ExpenseRow({ userId, token, panel, onRevoked }: {
  userId: string; token: ExpenseToken; onRevoked: () => void;
  panel: Pick<ReturnType<typeof useAccessPanel>, "busy" | "run">;
}) {
  const { busy, run } = panel;
  const client = useQueryClient();
  const { trackChange } = useUndo();
  const [editing, setEditing] = useState(false);
  const [kept, setKept] = useState<string | null>(null);
  const url = expensesPath + "/" + token.id;
  const { expired, badge, when } = tokenState(token);
  const details = [`Adds expenses for ${token.person}`, `up to ${fmtExact(token.maxAmountCents)} each`, ...when, `${token.addedToday} added today`];

  if (editing) {
    return <form aria-label={`Edit ${token.name}`} className="flex flex-col gap-4 border-be pbe-3" onSubmit={event => {
      event.preventDefault();
      const input = new FormData(event.currentTarget);
      void run(async () => { await api.patch(url, { name: input.get("name"), ...readExpenseFields(input) }); setEditing(false); });
    }}>
      <SettingsField id={"name-" + token.id} label="Agent name"><Input required id={"name-" + token.id} name="name" defaultValue={token.name} /></SettingsField>
      <ExpenseFields userId={userId} token={token} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>Save</Button>
        <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
      </div>
    </form>;
  }
  return <>
    <AccessRow title={<>{token.name} {badge}</>} detail={details.join(" · ")}>
      <div className="flex flex-wrap gap-2">
        {!expired && <Button variant="outline" size="sm" disabled={busy} aria-label={`${token.paused ? "Resume" : "Pause"} ${token.name}`} onClick={() => void run(() => api.patch(url, { paused: !token.paused }))}>{token.paused ? "Resume" : "Pause"}</Button>}
        <Button variant="outline" size="sm" disabled={busy} aria-label={`Edit ${token.name}`} onClick={() => setEditing(true)}>Edit</Button>
        <ConfirmButton variant="outline" disabled={busy} title={`Undo every expense ${token.name} added?`} body="Expenses somebody has changed since will stay." action="Undo expenses"
          onConfirm={() => void run(async () => {
            const done = await api.post<{ undone: number; kept: unknown[]; changeId: number | null }>(url + "/undo");
            if (done.changeId !== null) trackChange({ changeId: done.changeId, label: `${expenses(done.undone)} added by ${token.name} removed` });
            setKept(done.kept.length ? `${expenses(done.kept.length)} stayed because somebody changed ${done.kept.length === 1 ? "it" : "them"}.` : done.undone ? null : "Nothing to undo.");
            void invalidateLedger(client);
          })}>Undo everything it added</ConfirmButton>
        <ConfirmButton variant="destructive" disabled={busy} aria-label={`Revoke ${token.name}`}
          title={`Revoke ${token.name}?`} body="Its token stops working for good. The expenses it added stay." action="Revoke"
          onConfirm={() => void run(async () => { await api.del(url); onRevoked(); })}>Revoke</ConfirmButton>
      </div>
    </AccessRow>
    {kept && <p role="status">{kept}</p>}
  </>;
}
