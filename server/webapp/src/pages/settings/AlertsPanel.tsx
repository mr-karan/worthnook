import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { plainInput, SecretField, ServerCard, ServerForm, type ServerSettings, useServerForm } from "./serverSettings";
import { SettingsField } from "./SettingsField";

export function AlertsPanel({ userId }: { userId: string }) {
  return <ServerCard userId={userId} id="alerts" title="Telegram"
    description="Send the same alerts to a Telegram chat.">
    {data => <AlertsForm userId={userId} saved={data.alerts} />}
  </ServerCard>;
}

type Alerts = ServerSettings["alerts"];
const fill = (saved: Alerts) => ({ enabled: saved.enabled, botToken: "", chatId: saved.chatId });

function AlertsForm({ userId, saved }: { userId: string; saved: Alerts }) {
  const [form, setForm] = useState(() => fill(saved));
  const { busy, errors, message, save, test, formRef } = useServerForm(userId, "alerts", ["botToken", "chatId"]);

  function submit(change: { enabled?: boolean; botToken?: string | null } = {}) {
    void save({ ...form, botToken: form.botToken || undefined, ...change }, {}, next => {
      setForm(fill(next.alerts));
      if (!next.alerts.enabled) return { text: "Saved. Alerts are off." };
      return test<{ error: string | null }>().then(({ error }) => error
        ? { text: `Saved, but the test failed. ${error}.`, failed: true }
        : { text: "Saved. Check Telegram for the test message." });
    });
  }

  return <ServerForm formRef={formRef} id="alerts" busy={busy} message={message} action={form.enabled ? "Save and test" : "Save"} onSave={submit}>
    <SettingsField id="alerts-enabled" label="Send alerts">
      <Switch id="alerts-enabled" className="md:mt-2" checked={form.enabled} disabled={busy !== null}
        onCheckedChange={enabled => setForm({ ...form, enabled })} />
    </SettingsField>
    <SecretField id="alerts-token" label="Bot token" hint="In Telegram, send /newbot to @BotFather and copy the token." error={errors.botToken}
      source={saved.botToken} value={form.botToken} disabled={busy !== null}
      onChange={botToken => setForm({ ...form, botToken,
        enabled: form.enabled || (!form.botToken && botToken !== "" && !saved.enabled && saved.botToken === "none") })}
      onRemove={() => submit({ botToken: null, enabled: false })} />
    <SettingsField id="alerts-chat" label="Chat ID" hint="Send your bot a message and leave this empty to use that chat." error={errors.chatId}>
      <Input id="alerts-chat" {...plainInput} value={form.chatId} disabled={busy !== null} aria-invalid={!!errors.chatId || undefined}
        aria-describedby="alerts-chat-help" onChange={event => setForm({ ...form, chatId: event.target.value })} />
    </SettingsField>
  </ServerForm>;
}
