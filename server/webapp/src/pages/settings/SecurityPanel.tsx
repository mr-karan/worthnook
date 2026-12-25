import { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AUTH_STATUS_KEY } from "@/api/auth";
import { addPasskey, supportsPasskeys } from "@/api/passkeys";
import { RecoveryCodes } from "@/components/RecoveryCodes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/hooks/useSession";
import { api, ApiError } from "@/lib/api";
import { AccessPanel, AccessRow, shortDate, useAccessPanel } from "./AccessPanel";

type Passkey = { id: string; name: string; createdAt: number; lastUsedAt: number | null };
type Action = "Add passkey" | "Regenerate recovery codes";
const path = "/api/v1/auth/passkeys";

export function SecurityPanel({ userId, hasPassword }: { userId: string; hasPassword: boolean }) {
  const { data, busy, run, feedback } = useAccessPanel<{ passkeys: Passkey[] }>(userId, path);
  const [editing, setEditing] = useState<Passkey>();
  const [codes, setCodes] = useState<string[]>();
  const [reauth, setReauth] = useState<Action>();
  const client = useQueryClient();
  const { logOut } = useSession();
  const navigate = useNavigate();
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
  return <AccessPanel title="Passkeys & recovery" description="Use your fingerprint, face or device PIN to sign in.">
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
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(key)}>Rename</Button>
        <Button size="sm" variant="destructive" disabled={busy || locked} onClick={() => {
          if (window.confirm("Delete " + key.name + "?")) void run(async () => {
            await api.del(path + "/" + key.id);
            await refresh();
          });
        }}>Delete</Button>
      </AccessRow>)}
    {locked && <p>Set a password before deleting your last passkey.</p>}
    {!supportsPasskeys() && <p>To add a passkey, open Worthnook over HTTPS in a browser that supports passkeys.</p>}
    {!reauth ? <div className="flex flex-wrap gap-2">
      <Button disabled={busy || !supportsPasskeys()} onClick={() => perform("Add passkey")}>Add passkey</Button>
      <Button variant="outline" disabled={busy} onClick={() => {
        if (window.confirm("Replace all unused recovery codes? Your old codes will stop working.")) perform("Regenerate recovery codes");
      }}>Regenerate recovery codes</Button>
    </div> : <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
      event.preventDefault();
      perform(reauth, String(new FormData(event.currentTarget).get("password")));
    }}>
      <p className="w-full">Confirm your identity to continue.</p>
      {hasPassword ? <>
        <Input type="password" required name="password" autoComplete="current-password" placeholder="Current password" aria-label="Confirm current password" />
        <Button type="submit" disabled={busy}>{reauth}</Button>
      </> : <Button type="button" disabled={busy} onClick={() => void run(async () => {
        await logOut();
        navigate("/login", { state: { from: "/settings#security" } });
      })}>Sign in again</Button>}
      <Button type="button" variant="ghost" onClick={() => setReauth(undefined)}>Cancel</Button>
    </form>}
    {feedback}
    {codes && <>
      <RecoveryCodes key={codes[0]} codes={codes} />
      <Button variant="outline" className="self-start" onClick={() => setCodes(undefined)}>Hide codes</Button>
    </>}
  </AccessPanel>;
}
