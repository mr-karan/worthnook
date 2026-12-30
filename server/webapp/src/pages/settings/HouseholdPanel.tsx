import { type ReactNode, useState } from "react";
import { CopyButton } from "@/components/RecoveryCodes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { type Member, MEMBERS_PATH as members } from "@/api/household";
import { api, ApiError } from "@/lib/api";
import type { HouseholdUser } from "@/lib/types";
import { AccessPanel, AccessRow, shortDate, useAccessPanel } from "./AccessPanel";
import { ConfirmButton } from "./ConfirmButton";
import { ConfirmIdentity } from "./ConfirmIdentity";
import { SettingsField } from "./SettingsField";

type Invite = { id: string; label: string | null; role: string; expiresAt: number };
const invites = "/api/v1/auth/invites";
const roles: Record<string, string> = { member: "Member", owner: "Owner" };

/** An address that means "this computer" on whichever device opens it. */
const onlyHere = (url: string) => /^(localhost|.*\.localhost|127\..*|\[::1\])$/.test(new URL(url).hostname);

function waysIn({ passkeyCount, hasPassword }: Member) {
  return [...(hasPassword ? ["Password"] : []), ...(passkeyCount ? [`${passkeyCount} ${passkeyCount === 1 ? "passkey" : "passkeys"}`] : [])];
}

function OneTimeLink({ url, label, onHide, children }: { url: string; label: string; onHide: () => void; children: ReactNode }) {
  return <div className="flex flex-col gap-3 rounded-xl bg-muted p-4">
    <p>{children}</p>
    <code className="select-all wrap-anywhere">{url}</code>
    <CopyButton value={url} label={label} />
    {onlyHere(url) && <p role="alert"><strong>This link only works on this computer.</strong> For somebody on another device, open Worthnook at an address that device can reach and make a new link there.</p>}
    <Button variant="ghost" className="self-start" onClick={onHide}>Hide link</Button>
  </div>;
}

export function HouseholdPanel({ user }: { user: HouseholdUser }) {
  const owner = user.role === "owner";
  const { data, busy, run, feedback } = useAccessPanel<{ members: Member[]; invites?: Invite[] }>(user.id, members);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<{ id: string; url: string }>();
  const [reset, setReset] = useState<{ person: Member; url?: string }>();

  const createReset = (person: Member, currentPassword?: string) => void run(async () => {
    try {
      const { url } = await api.post<{ url: string }>(`${members}/${person.id}/password-reset`, { currentPassword });
      setReset({ person, url });
    } catch (error) {
      // Shows the form that asks who is there.
      if (error instanceof ApiError && error.details?.code === "reauth_required") setReset({ person });
      else throw error;
    }
  });

  return <AccessPanel title="Household" description="Everyone here shares one budget, and sees and can change all of it.">
    {data?.members.map(person => <AccessRow key={person.id}
      title={<>{person.name}{user.id === person.id && " (you)"} <Badge variant="secondary">{roles[person.role]}</Badge></>}
      detail={["@" + person.username, ...waysIn(person)].join(" · ")}>
      {owner && person.role === "member" && <Button variant="outline" size="sm" disabled={busy} aria-label={`Create reset link for ${person.name}`}
        onClick={() => createReset(person)}>Create reset link</Button>}
      {owner && user.id !== person.id && <ConfirmButton variant="destructive" disabled={busy} aria-label={`Remove ${person.name}`}
        title={`Remove ${person.name}?`} body={`${person.name} is logged out everywhere and can’t log in again. Everything they logged stays.`} action="Remove"
        onConfirm={() => void run(async () => {
          await api.del(members + "/" + person.id);
          if (reset?.person.id === person.id) setReset(undefined);
        })}>Remove</ConfirmButton>}
    </AccessRow>)}
    {reset?.url ? <OneTimeLink url={reset.url} label="Copy reset link" onHide={() => setReset(undefined)}>
      Send this link to {reset.person.name} privately. It sets a new password, works once and ends in one hour. You won’t see it again.
    </OneTimeLink> : reset && <ConfirmIdentity action="Create reset link" busy={busy} run={run} returnTo="/settings#household"
      hasPassword={data?.members.find(person => person.id === user.id)?.hasPassword !== false}
      onConfirm={password => createReset(reset.person, password)} onCancel={() => setReset(undefined)} />}
    {owner && <>
      {!!data?.invites?.length && <h3 className="font-semibold">Pending invitations</h3>}
      {data?.invites?.map(invite => <AccessRow key={invite.id} title={invite.label || "Invitation"}
        detail={`${roles[invite.role]} · Expires ${shortDate(invite.expiresAt)}`}>
        <Button variant="outline" size="sm" disabled={busy} aria-label={`Cancel invite${invite.label ? ` for ${invite.label}` : `, expires ${shortDate(invite.expiresAt)}`}`} onClick={() => void run(async () => {
          await api.del(invites + "/" + invite.id);
          if (link?.id === invite.id) setLink(undefined);
        })}>Cancel invite</Button>
      </AccessRow>)}
      {link && <OneTimeLink url={link.url} label="Copy invite link" onHide={() => setLink(undefined)}>
        Copy this link now. You won’t see it again. The first person who uses it can join, so send it privately.
      </OneTimeLink>}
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
        <SettingsField id="invite-label" label="Who is it for? (optional)" hint="Only owners see this."><Input id="invite-label" name="label" aria-describedby="invite-label-help" /></SettingsField>
        <SettingsField id="invite-role" label="Role" hint="Both see and change the whole budget. An owner can also invite and remove people, import files, and manage agents, apps and the server’s settings.">
          <NativeSelect id="invite-role" name="role" aria-describedby="invite-role-help"><option value="member">Member</option><option value="owner">Owner</option></NativeSelect>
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
