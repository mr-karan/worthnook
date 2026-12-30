import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { AccessPanel, AccessRow, shortDate, useAccessPanel } from "./AccessPanel";
import { ConfirmButton } from "./ConfirmButton";

type Device = { id: string; device: string; createdAt: number; lastUsedAt: number; current: boolean };
const path = "/api/v1/auth/sessions";

export function DevicesPanel({ userId }: { userId: string }) {
  const { data, busy, run, feedback } = useAccessPanel<{ sessions: Device[] }>(userId, path);
  return <AccessPanel title="Logged-in devices" description="Log out any device you no longer use.">
    {data?.sessions.map(({ id, device, createdAt, lastUsedAt, current }) => <AccessRow key={id}
      title={<>{device} {current && <Badge variant="secondary">This device</Badge>}</>}
      // The server notes use once a day, so the date can be a day behind.
      detail={`Signed in ${shortDate(createdAt)}${current ? "" : ` · Last used around ${shortDate(lastUsedAt)}`}`}>
      {!current && <ConfirmButton variant="outline" disabled={busy} aria-label={`Log out ${device}, logged in ${shortDate(createdAt)}`}
        title={`Log out ${device}?`} body="Anyone using it will have to log in again." action="Log out"
        onConfirm={() => void run(() => api.del(path + "/" + id))}>Log out</ConfirmButton>}
    </AccessRow>)}
    {data && data.sessions.length > 1 && <ConfirmButton size="default" variant="outline" className="self-start" disabled={busy}
      title="Log out all other devices?" body="You stay logged in here." action="Log out"
      onConfirm={() => void run(() => api.del(path))}>Log out all other devices</ConfirmButton>}
    {feedback}
  </AccessPanel>;
}
