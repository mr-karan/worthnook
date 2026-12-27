import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { momentText } from "@/lib/dates";
import { canLock, copyDate, isOn, turnOff, turnOn } from "@/lib/offlineCopy";
import { syncWaiting } from "@/lib/waiting";
import { AccessPanel, useAccessPanel } from "./AccessPanel";

export function OfflinePanel({ userId, username }: { userId: string; username: string }) {
  const client = useQueryClient();
  const { data } = useAccessPanel<{ passkeys: unknown[] }>(userId, "/api/v1/auth/passkeys");
  const [state, setState] = useState<{ on: boolean; at?: number }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const read = async () => setState({ on: await isOn(username), at: await copyDate() });
  useEffect(() => { void read(); }, [username]);

  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await syncWaiting(username);
      await read();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not change this. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const possible = canLock();
  const hasPasskey = !!data?.passkeys.length;
  return <AccessPanel title="Offline figures"
    description="Keep an encrypted copy in this browser for when the server can’t be reached. You can look at your figures and log expenses, which are sent later. Only your passkey opens it.">
    {!possible ? <p>Open Worthnook over HTTPS in a browser that supports passkeys.</p>
      : state?.on ? <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1">{state.at ? `On. Last copied ${momentText(state.at)}.` : "On. The first copy is not ready yet."}</p>
        <Button variant="outline" disabled={busy} onClick={() => void change(turnOff)}>Turn off and delete</Button>
      </div>
      : state && data && (hasPasskey
        ? <Button className="self-start" disabled={busy} onClick={() => void change(() => turnOn(client, username))}>Turn on</Button>
        : <p>Add a passkey first.</p>)}
    {error && <FieldError role="alert">{error}</FieldError>}
  </AccessPanel>;
}
