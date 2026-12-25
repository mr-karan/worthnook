import { useState } from "react";
import { CopyButton } from "@/components/RecoveryCodes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { api } from "@/lib/api";
import type { HouseholdUser } from "@/lib/types";
import { AccessPanel, AccessRow, shortDate, useAccessPanel } from "./AccessPanel";
import { SettingsField } from "./SettingsField";

type Invite = { id: string; label: string | null; role: string; expiresAt: number };
type Member = HouseholdUser & { passkeyCount: number; hasPassword: boolean };
const members = "/api/v1/auth/members";
const invites = "/api/v1/auth/invites";

export function HouseholdPanel({ user }: { user: HouseholdUser }) {
  const owner = user.role === "owner";
  const { data, busy, run, feedback } = useAccessPanel<{ members: Member[]; invites?: Invite[] }>(user.id, members);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<{ id: string; url: string }>();

  return <AccessPanel title="Household" description="Everyone can view and edit this ledger. Owners also manage invitations, members and connected apps.">
    {data?.members.map(person => <AccessRow key={person.id}
      title={<>{person.name}{user.id === person.id && " (you)"} <Badge variant="secondary">{person.role}</Badge></>}
      detail={`@${person.username} · ${person.passkeyCount} ${person.passkeyCount === 1 ? "passkey" : "passkeys"}${person.hasPassword ? " · Password" : ""}`}>
      {owner && user.id !== person.id && <Button variant="destructive" size="sm" disabled={busy} onClick={() => {
        if (window.confirm(`Remove ${person.name} and their sign-in methods? Ledger entries will stay.`)) {
          void run(() => api.del(members + "/" + person.id));
        }
      }}>Remove</Button>}
    </AccessRow>)}
    {owner && <>
      {!!data?.invites?.length && <h3 className="font-semibold">Pending invitations</h3>}
      {data?.invites?.map(invite => <AccessRow key={invite.id} title={invite.label || "Invitation"}
        detail={`${invite.role} · Expires ${shortDate(invite.expiresAt)}`}>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => {
          await api.del(invites + "/" + invite.id);
          if (link?.id === invite.id) setLink(undefined);
        })}>Revoke invite</Button>
      </AccessRow>)}
      {link && <div className="flex flex-col gap-3 rounded-xl bg-muted p-4">
        <p>Copy this link now and share it privately. The first person who uses it can join.</p>
        <code className="select-all wrap-anywhere">{link.url}</code>
        <CopyButton value={link.url} label="Copy invite link" />
        <Button variant="ghost" className="self-start" onClick={() => setLink(undefined)}>Hide link</Button>
      </div>}
      {open ? <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault();
        const input = new FormData(event.currentTarget);
        void run(async () => {
          setLink(await api.post(invites, {
            label: String(input.get("label")).trim() || undefined, role: input.get("role"), expiresInDays: Number(input.get("days")),
          }));
          setOpen(false);
        });
      }}>
        <SettingsField id="invite-label" label="Label (optional)"><Input id="invite-label" name="label" placeholder="Who is this for?" /></SettingsField>
        <SettingsField id="invite-role" label="Role">
          <NativeSelect id="invite-role" name="role"><option value="member">Member</option><option value="owner">Owner</option></NativeSelect>
        </SettingsField>
        <SettingsField id="invite-days" label="Expires in days">
          <Input id="invite-days" name="days" type="number" required min={1} max={30} defaultValue={7} />
        </SettingsField>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Create invite link</Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </form> : !link && <Button className="self-start" disabled={busy} onClick={() => setOpen(true)}>Invite member</Button>}
    </>}
    {feedback}
  </AccessPanel>;
}
