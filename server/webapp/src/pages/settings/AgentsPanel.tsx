import { useState } from "react";
import { CopyButton } from "@/components/RecoveryCodes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { api } from "@/lib/api";
import { AccessPanel, AccessRow, shortDate, useAccessPanel } from "./AccessPanel";
import { type ExpenseToken, ExpenseFields, ExpenseRow, expensesPath, readExpenseFields } from "./ExpenseAccess";
import { SettingsField } from "./SettingsField";

type Token = {
  id: string; name: string; scope: "read-only" | "full"; paused: boolean;
  expiresAt: number | null; lastUsedAt: number | null;
};
type Issued = { id: string; token: string; config: { mcpServers: { worthnook: { url: string } } } };
const path = "/api/v1/tokens";

function Reveal({ issued, close }: { issued: Issued; close: () => void }) {
  const [client, setClient] = useState("Claude Code");
  const url = issued.config.mcpServers.worthnook.url;
  const json = client === "Other clients";
  const install = client === "Codex"
    ? `export WORTHNOOK_TOKEN && codex mcp add worthnook --url "${url}" --bearer-token-env-var WORTHNOOK_TOKEN && exec codex`
    : `claude mcp add --transport http --scope user worthnook "${url}" --header "Authorization: Bearer $WORTHNOOK_TOKEN"`;
  const setup = json ? JSON.stringify(issued.config, null, 2)
    : `bash -c 'read -rsp "Paste token: " WORTHNOOK_TOKEN && echo && test -n "$WORTHNOOK_TOKEN" && ${install}'`;
  return <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted p-4">
    <strong>Save this token now. You won’t see it again.</strong>
    <code className="select-all text-sm wrap-anywhere">{issued.token}</code>
    <CopyButton value={issued.token} label="Copy token" />
    <label className="grid gap-2 font-semibold">Set up
      <NativeSelect value={client} onChange={e => setClient(e.target.value)}>
        <option>Claude Code</option><option>Codex</option><option value="Other clients">Other clients (JSON)</option>
      </NativeSelect>
    </label>
    {!json && <p>Run this command in your terminal. Paste the token at the prompt and press Enter. The token stays hidden.</p>}
    <pre className="select-all text-xs whitespace-pre-wrap wrap-anywhere">{setup}</pre>
    <CopyButton key={client} value={setup} label={json ? "Copy MCP JSON" : "Copy command"} />
    {client === "Codex" && <p>This starts Codex with the token for this session. Run the command again to start a new session.</p>}
    <Button variant="outline" size="sm" className="self-start" onClick={close}>Hide token</Button>
  </div>;
}

export function AgentsPanel({ userId }: { userId: string }) {
  const panel = useAccessPanel<{ tokens: Token[] }>(userId, path);
  const { data, run, feedback } = panel;
  const expenses = useAccessPanel<{ tokens: ExpenseToken[] }>(userId, expensesPath);
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("read-only");
  const [issued, setIssued] = useState<Issued>();
  const busy = panel.busy || expenses.busy;
  const revoked = (id: string) => { if (issued?.id === id) setIssued(undefined); };
  return <AccessPanel title="Agents" description="Give each agent its own token so you can stop its access separately.">
    {issued && <Reveal issued={issued} close={() => setIssued(undefined)} />}
    {data?.tokens.map(token => {
      const expired = token.expiresAt !== null && token.expiresAt <= Date.now();
      const status = expired ? "Expired" : token.paused ? "Paused" : "Active";
      const url = path + "/" + token.id;
      const details = [token.scope === "full" ? "Full access" : "Read-only",
        token.expiresAt ? (expired ? "Expired " : "Expires ") + shortDate(token.expiresAt) : null,
        token.lastUsedAt ? "Last used " + shortDate(token.lastUsedAt) : "Never used"];
      return <AccessRow key={token.id} title={<>{token.name} <Badge variant={status === "Active" ? "positive" : "secondary"}>{status}</Badge></>}
        detail={details.filter(Boolean).join(" · ")}>
        <div className="flex flex-wrap gap-2">
          {!expired && <Button variant="outline" size="sm" disabled={busy} onClick={() =>
            void run(() => api.patch(url, { paused: !token.paused }))}>{token.paused ? "Resume" : "Pause"}</Button>}
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => {
            if (window.confirm(`Revoke access for ${token.name}? This cannot be undone.`)) void run(async () => {
              await api.del(url);
              revoked(token.id);
            });
          }}>Revoke</Button>
        </div>
      </AccessRow>;
    })}
    {expenses.data?.tokens.map(token => <ExpenseRow key={token.id} userId={userId} token={token} panel={expenses} onRevoked={() => revoked(token.id)} />)}
    {!issued && (open ? <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault();
        const input = new FormData(event.currentTarget);
        const expiry = String(input.get("expiry"));
        const common = { name: input.get("name"), expiresAt: expiry ? new Date(expiry).getTime() : null };
        const adds = scope === "expenses";
        void (adds ? expenses : panel).run(async () => {
          setIssued(await api.post<Issued>(adds ? expensesPath : path, adds
            ? { ...common, userId: input.get("userId"), ...readExpenseFields(input) } : { ...common, scope }));
          setOpen(false);
        });
      }}>
        <SettingsField id="token-name" label="Agent name"><Input required id="token-name" name="name" placeholder="Claude Code" /></SettingsField>
        <SettingsField id="token-scope" label="Access">
          <NativeSelect id="token-scope" className="w-full" value={scope} onChange={event => setScope(event.target.value)}>
            <option value="read-only">Read-only · Can look and suggest</option>
            <option value="expenses">Add expenses · Logs purchases, sees no balances</option>
            <option value="full">Full · Can change the ledger</option>
          </NativeSelect>
        </SettingsField>
        {scope === "expenses" && <ExpenseFields userId={userId} />}
        <details>
          <summary className="focus-ring font-medium">Set an expiry</summary>
          <SettingsField id="token-expiry" label="Expiry (local time)">
            <Input id="token-expiry" name="expiry" type="datetime-local" className="dark:scheme-dark" />
          </SettingsField>
        </details>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Create token</Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </form> : <Button className="self-start" disabled={busy} onClick={() => setOpen(true)}>Add agent</Button>)}
    {feedback}
    {panel.data && expenses.feedback}
  </AccessPanel>;
}
