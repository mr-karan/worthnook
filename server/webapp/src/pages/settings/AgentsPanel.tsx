import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/RecoveryCodes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { api } from "@/lib/api";
import { AccessPanel, AccessRow, shortDate, useAccessPanel } from "./AccessPanel";
import { SettingsField } from "./SettingsField";

type Token = {
  id: string; name: string; scope: "read-only" | "full"; paused: boolean;
  expiresAt: number | null; lastUsedAt: number | null;
};
type Issued = Token & { token: string; config: { mcpServers: { worthnook: { url: string } } } };
const path = "/api/v1/tokens";

function Reveal({ issued, close }: { issued: Issued; close: () => void }) {
  const [client, setClient] = useState("Claude Code");
  const url = issued.config.mcpServers.worthnook.url;
  const json = client === "Other clients";
  const setup = json ? JSON.stringify(issued.config, null, 2)
    : client === "Codex"
      ? `export WORTHNOOK_TOKEN="$(cat "$HOME/.worthnook-token")"
codex mcp add worthnook --url ${url} --bearer-token-env-var WORTHNOOK_TOKEN`
      : `claude mcp add --transport http --scope user worthnook ${url} --header "Authorization: Bearer $(cat "$HOME/.worthnook-token")"`;
  return <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted p-4">
    <strong>Save this token now. You won’t see it again.</strong>
    <code className="select-all text-sm wrap-anywhere">{issued.token}</code>
    <CopyButton value={issued.token} label="Copy token" />
    <label className="grid gap-2 font-semibold">Set up
      <NativeSelect value={client} onChange={e => setClient(e.target.value)}>
        <option>Claude Code</option><option>Codex</option><option value="Other clients">Other clients (JSON)</option>
      </NativeSelect>
    </label>
    {!json && <p>Save the token in a private file at <code>~/.worthnook-token</code>, then run this in your terminal.</p>}
    <pre className="select-all text-xs whitespace-pre-wrap wrap-anywhere">{setup}</pre>
    <CopyButton key={client} value={setup} label={json ? "Copy MCP JSON" : "Copy command"} />
    {client === "Codex" && <p>Start Codex in this shell. Run the export again in new shells.</p>}
    <Button variant="outline" className="self-start" onClick={close}>Hide token</Button>
  </div>;
}

export function AgentsPanel({ userId }: { userId: string }) {
  const { data, busy, run, feedback } = useAccessPanel<{ tokens: Token[] }>(userId, path);
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<Issued>();
  return <AccessPanel title="Agents" description="Give each agent its own token so you can stop its access separately.">
    {data?.tokens.map(token => {
      const expired = token.expiresAt !== null && token.expiresAt <= Date.now();
      const status = expired ? "Expired" : token.paused ? "Paused" : "Active";
      const url = path + "/" + token.id;
      const details = [token.scope === "full" ? "Full access" : "Read-only",
        token.expiresAt ? (expired ? "Expired " : "Expires ") + shortDate(token.expiresAt) : null,
        token.lastUsedAt ? "Last used " + shortDate(token.lastUsedAt) : "Never used"];
      return <AccessRow key={token.id} title={<>{token.name} <Badge variant={status === "Active" ? "positive" : "secondary"}>{status}</Badge></>}
        detail={details.filter(Boolean).join(" · ")}>
        {!expired && <Button variant="outline" size="sm" disabled={busy} onClick={() =>
          void run(() => api.patch(url, { paused: !token.paused }))}>{token.paused ? "Resume" : "Pause"}</Button>}
        <Button variant="destructive" size="sm" disabled={busy} onClick={() => {
          if (window.confirm(`Revoke access for ${token.name}? This cannot be undone.`)) void run(async () => {
            await api.del(url);
            if (issued?.id === token.id) setIssued(undefined);
          });
        }}>Revoke</Button>
      </AccessRow>;
    })}
    {issued ? <Reveal issued={issued} close={() => setIssued(undefined)} /> :
      open ? <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault();
        const input = new FormData(event.currentTarget);
        const expiry = String(input.get("expiry"));
        void run(async () => {
          setIssued(await api.post<Issued>(path, {
            name: input.get("name"), scope: input.get("scope"), expiresAt: expiry ? new Date(expiry).getTime() : null,
          }));
          setOpen(false);
        });
      }}>
        <SettingsField id="token-name" label="Agent name"><Input required id="token-name" name="name" placeholder="Claude Code" /></SettingsField>
        <SettingsField id="token-scope" label="Access">
          <NativeSelect id="token-scope" name="scope"><option value="read-only">Read-only · Can look and suggest</option><option value="full">Full · Can change the ledger</option></NativeSelect>
        </SettingsField>
        <details className="group">
          <summary className="inline-flex min-h-11 items-center gap-2 font-medium">Set an expiry<ChevronDown aria-hidden className="size-4 group-open:rotate-180" /></summary>
          <SettingsField id="token-expiry" label="Expiry (local time)">
            <Input id="token-expiry" name="expiry" type="datetime-local" />
          </SettingsField>
        </details>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Create token</Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </form> : <Button className="self-start" disabled={busy} onClick={() => setOpen(true)}>Add agent</Button>}
    {feedback}
  </AccessPanel>;
}
