import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { pushIsOn, pushSupport, turnPushOff, turnPushOn } from "@/lib/push";
import { AccessPanel } from "./AccessPanel";

export function NotificationsPanel() {
  const support = pushSupport();
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (support === "yes") void pushIsOn().then(setOn, () => setOn(false)); }, [support]);

  async function change(action: () => Promise<string | null | void>, next: boolean) {
    setBusy(true);
    setError("");
    try {
      const failed = await action();
      setOn(next);
      if (failed) setError(`Notifications are on, but the test failed. ${failed}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not change this. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <AccessPanel title="Notifications on this device"
    description="Get a notification when a bill is due, an account will run short or a category is overspent.">
    {support === "install" ? <p>First, tap Share and choose Add to Home Screen. Then open Worthnook from there and come back to this page.</p>
      : support === "no" ? <p>Open Worthnook over HTTPS in a browser that supports notifications.</p>
        : on === undefined ? null : on
          ? <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1">On.</p>
            <Button variant="outline" disabled={busy} onClick={() => void change(turnPushOff, false)}>Turn off</Button>
          </div>
          : <>
            <p>Names and amounts can show on the lock screen.</p>
            <Button className="self-start" disabled={busy} onClick={() => void change(turnPushOn, true)}>Turn on</Button>
          </>}
    {error && <FieldError role="alert">{error}</FieldError>}
  </AccessPanel>;
}
