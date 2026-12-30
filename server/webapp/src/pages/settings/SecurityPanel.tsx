import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AUTH_STATUS_KEY } from "@/api/auth";
import { addPasskey, supportsPasskeys } from "@/api/passkeys";
import { RecoveryCodes } from "@/components/RecoveryCodes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import { AccessPanel, AccessRow, shortDate, useAccessPanel } from "./AccessPanel";
import { ConfirmButton } from "./ConfirmButton";
import { ConfirmIdentity } from "./ConfirmIdentity";

type Passkey = { id: string; name: string; createdAt: number; lastUsedAt: number | null };
type Action = "Add passkey" | "Regenerate recovery codes";
const path = "/api/v1/auth/passkeys";

export function SecurityPanel({ userId, hasPassword }: { userId: string; hasPassword: boolean }) {
  const { data, busy, run, feedback } = useAccessPanel<{ passkeys: Passkey[] }>(userId, path);
  const [editing, setEditing] = useState<Passkey>();
  const [codes, setCodes] = useState<string[]>();
  const [reauth, setReauth] = useState<Action>();
  const client = useQueryClient();
  const locked = !hasPassword && data?.passkeys.length === 1;

  async function refresh() {
    await client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
    await client.invalidateQueries({ queryKey: ["access", userId, "/api/v1/auth/members"] });
  }
  function perform(action: Action, password?: string) {
    void run(async () => {
      try {
        if (action === "Add passkey") {
          await addPasskey(password);
          await refresh();
        } else {
          const result = await api.post<{ recoveryCodes: string[] }>("/api/v1/auth/recovery/regenerate", { currentPassword: password });
          setCodes(result.recoveryCodes);
        }
        setReauth(undefined);
      } catch (err) {
        if (err instanceof ApiError && err.details?.code === "reauth_required") setReauth(action);
        else throw err;
      }
    });
  }
  return <AccessPanel title="Passkeys & recovery" description="Use your fingerprint, face or device PIN to log in.">
    {data?.passkeys.map(key => editing?.id === key.id ?
      <form key={key.id} className="flex flex-wrap items-center gap-2" onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          await api.patch(path + "/" + key.id, { name: editing.name.trim() });
          setEditing(undefined);
        });
      }}>
        <Input className="flex-[1_1_12rem]" aria-label="Passkey name" value={editing.name} onChange={event => setEditing({ ...key, name: event.target.value })} />
        <Button type="submit" disabled={busy || !editing.name.trim()}>Save name</Button>
        <Button type="button" variant="ghost" onClick={() => setEditing(undefined)}>Cancel</Button>
      </form> :
      <AccessRow key={key.id} title={key.name}
        detail={`Added ${shortDate(key.createdAt)} · ${key.lastUsedAt ? "Last used " + shortDate(key.lastUsedAt) : "Never used"}`}>
        <Button size="sm" variant="outline" disabled={busy} aria-label={`Rename ${key.name}`} onClick={() => setEditing(key)}>Rename</Button>
        <ConfirmButton variant="destructive" disabled={busy || locked} aria-label={`Delete ${key.name}`}
          title={`Delete ${key.name}?`} body="You can’t log in with this passkey any more." action="Delete"
          onConfirm={() => void run(async () => {
            await api.del(path + "/" + key.id);
            await refresh();
          })}>Delete</ConfirmButton>
      </AccessRow>)}
    {locked && <p>Set a password before deleting your last passkey.</p>}
    {!supportsPasskeys() && <p>To add a passkey, open Worthnook over HTTPS in a browser that supports passkeys.</p>}
    {!reauth ? <div className="flex flex-wrap gap-2">
      <Button disabled={busy || !supportsPasskeys()} onClick={() => perform("Add passkey")}>Add passkey</Button>
      <ConfirmButton size="default" variant="outline" disabled={busy} title="Replace your recovery codes?" body="Your old codes will stop working." action="Replace codes"
        onConfirm={() => perform("Regenerate recovery codes")}>Regenerate recovery codes</ConfirmButton>
    </div> : <ConfirmIdentity action={reauth} hasPassword={hasPassword} busy={busy} run={run} returnTo="/settings#security"
      onConfirm={password => perform(reauth, password)} onCancel={() => setReauth(undefined)} />}
    {feedback}
    {codes && <>
      <RecoveryCodes key={codes[0]} codes={codes} />
      <Button variant="outline" className="self-start" onClick={() => setCodes(undefined)}>Hide codes</Button>
    </>}
  </AccessPanel>;
}
