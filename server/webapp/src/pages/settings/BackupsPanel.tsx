import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import { momentText } from "@/lib/dates";
import { numberError, plainInput, ServerCard, ServerForm, type ServerSettings, useServerForm } from "./serverSettings";
import { SettingsField } from "./SettingsField";

const EVERY: Record<number, string> = { 0: "Never", 6: "Every 6 hours", 12: "Every 12 hours", 24: "Every day", 168: "Every week" };
const lastBackup = (at: number | null) =>
  at === null ? "No backup yet." : `Last backup: ${momentText(at)}.`;

export function BackupsPanel({ userId }: { userId: string }) {
  return <ServerCard userId={userId} id="backups" title="Backups"
    description={data => data ? lastBackup(data.backups.lastAt) : "Copies of the ledger, kept on the server."}>
    {data => <>
      {data.backups.failure && <CardContent><Alert variant="destructive">
        <AlertTitle>The last backup failed, {momentText(data.backups.failure.at)}.</AlertTitle>
        <AlertDescription>{data.backups.failure.reason}</AlertDescription>
      </Alert></CardContent>}
      <BackupsForm userId={userId} saved={data.backups} />
    </>}
  </ServerCard>;
}

function BackupsForm({ userId, saved }: { userId: string; saved: ServerSettings["backups"] }) {
  const [hours, setHours] = useState(saved.intervalHours);
  const [keep, setKeep] = useState(String(saved.keep));
  const { busy, errors, message, save, formRef } = useServerForm(userId, "backups", ["keep"]);
  // The server can be set to any number of hours.
  const choices = { ...EVERY, ...(saved.intervalHours in EVERY ? {} : { [saved.intervalHours]: `Every ${saved.intervalHours} hours` }) };

  function submit() {
    const error = numberError(keep, 1, 1000);
    void save({ intervalHours: hours, keep: Number(keep) }, error ? { keep: error } : {}, () => {
      toast.add({ title: "Backups saved.", type: "success" });
      return null;
    });
  }

  return <ServerForm formRef={formRef} id="backups" busy={busy} message={message} action="Save" onSave={submit}>
    <SettingsField id="backup-every" label="Back up">
      <NativeSelect id="backup-every" value={hours} disabled={busy !== null} onChange={event => setHours(Number(event.target.value))}>
        {Object.entries(choices).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </NativeSelect>
    </SettingsField>
    <SettingsField id="backup-keep" label="Backups to keep" hint="Each new backup deletes the oldest beyond this." error={errors.keep}>
      <Input id="backup-keep" {...plainInput} inputMode="numeric" value={keep} disabled={busy !== null} aria-invalid={!!errors.keep || undefined}
        aria-describedby="backup-keep-help" onChange={event => setKeep(event.target.value)} />
    </SettingsField>
  </ServerForm>;
}
