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
  id: string; name: string; scope: "read-only" | "full"; prefix: string; paused: boolean;
  expiresAt: number | null; lastUsedAt: number | null;
};
type Issued = Token & { token: string; config: { mcpServers: { worthnook: { url: string } } } };
const path = "/api/v1/tokens";

function Reveal({ issued, close }: { issued: Issued; close: () => void }) {
  const json = JSON.stringify(issued.config, null, 2);
  return <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted p-4">
    <strong>Save this token now. It won’t be shown again.</strong>
    <code className="select-all wrap-anywhere">{issued.token}</code>
    <CopyButton value={issued.token} label="Copy token" />
    <p>Use this JSON with Claude Code or Cursor. For Codex, set the server URL below and supply the token through a bearer token environment variable.</p>
    <code className="select-all wrap-anywhere">{issued.config.mcpServers.worthnook.url}</code>
    <pre className="select-all text-xs whitespace-pre-wrap wrap-anywhere">{json}</pre>
    <CopyButton value={json} label="Copy MCP JSON" />
    <Button variant="outline" className="self-start" onClick={close}>Hide token</Button>
  </div>;
}

export function AppsPanel({ userId }: { userId: string }) {
  const { data, busy, run, feedback } = useAccessPanel<{ tokens: Token[] }>(userId, path);
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<Issued>();
  return <AccessPanel title="Connected apps & AI (MCP)" description="Give each app its own API token. Read-only apps can review your finances. Full access lets an app change the ledger.">
    {data?.tokens.map(token => {
      const expired = token.expiresAt !== null && token.expiresAt <= Date.now();
      const status = expired ? "Expired" : token.paused ? "Paused" : "Active";
      const url = path + "/" + token.id;
      const details = [token.scope === "full" ? "Full access" : "Read-only", token.prefix + "…",
        token.expiresAt ? "Expires " + shortDate(token.expiresAt) : "No expiry",
        token.lastUsedAt ? "Last used " + shortDate(token.lastUsedAt) : "Never used"];
      return <AccessRow key={token.id} title={<>{token.name} <Badge variant={status === "Active" ? "positive" : "secondary"}>{status}</Badge></>}
        detail={details.join(" · ")}>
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
        <SettingsField id="token-name" label="App name"><Input required id="token-name" name="name" placeholder="Desktop assistant" /></SettingsField>
        <SettingsField id="token-scope" label="Access">
          <NativeSelect id="token-scope" name="scope"><option value="read-only">Read-only</option><option value="full">Full access</option></NativeSelect>
        </SettingsField>
        <SettingsField id="token-expiry" label="Expiry (optional)" hint="Use your device’s local time.">
          <Input id="token-expiry" name="expiry" type="datetime-local" />
        </SettingsField>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Create token</Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </form> : <Button className="self-start" disabled={busy} onClick={() => setOpen(true)}>New API token</Button>}
    {feedback}
  </AccessPanel>;
}
