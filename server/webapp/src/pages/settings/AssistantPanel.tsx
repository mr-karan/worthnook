import { useState } from "react";

import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { numberError, plainInput, SecretField, ServerCard, ServerForm, type ServerSettings, useServerForm } from "./serverSettings";
import { SettingsField } from "./SettingsField";

const NUMBERS: Record<"answerTokens" | "timeoutSeconds" | "perMinute" | "atOnce", [min: number, max: number]> = { answerTokens: [500, 64_000], timeoutSeconds: [1, 300], perMinute: [0, 10_000], atOnce: [0, 1000] };
const NUMBER_FIELDS = Object.keys(NUMBERS) as (keyof typeof NUMBERS)[];
const FIELDS = ["baseUrl", "apiKey", "askModel", "parseModel", ...NUMBER_FIELDS] as const;
const EFFORTS = { none: "None", low: "Low", medium: "Medium", high: "High", xhigh: "Very high", max: "Highest" };

export function AssistantPanel({ userId }: { userId: string }) {
  return <ServerCard userId={userId} id="assistant" title="Assistant"
    description="Answers questions and fills in Log expense. Ledger details go to the provider below.">
    {data => <AssistantForm userId={userId} saved={data.assistant} />}
  </ServerCard>;
}

type Assistant = ServerSettings["assistant"];
const fill = ({ ready: _, ...saved }: Assistant) => ({
  ...saved, apiKey: "", answerTokens: String(saved.answerTokens), timeoutSeconds: String(saved.timeoutSeconds),
  perMinute: String(saved.perMinute), atOnce: String(saved.atOnce),
});

function AssistantForm({ userId, saved }: { userId: string; saved: Assistant }) {
  const [form, setForm] = useState(() => fill(saved));
  const [more, setMore] = useState(false);
  const { busy, errors, message, save, test, formRef } = useServerForm(userId, "assistant", FIELDS);
  const newAddress = form.baseUrl.trim() !== saved.baseUrl;

  function submit(apiKey: string | null | undefined = form.apiKey || undefined) {
    const invalid = Object.fromEntries(NUMBER_FIELDS.flatMap(field => {
      const error = numberError(form[field], ...NUMBERS[field]);
      return error ? [[field, error]] : [];
    }));
    if (invalid.timeoutSeconds || invalid.perMinute || invalid.atOnce) setMore(true);
    const numbers = Object.fromEntries(NUMBER_FIELDS.map(field => [field, Number(form[field])]));
    void save({ ...form, ...numbers, apiKey }, invalid, next => {
      setForm(fill(next.assistant));
      if (!next.assistant.enabled) return { text: "Saved. The assistant is off." };
      return test<{ askError: string | null; parseError: string | null }>().then(({ askError, parseError }) => askError || parseError
        ? { text: "Saved, but the test failed.", failed: true, errors: { ...(askError && { askModel: askError }), ...(parseError && { parseModel: parseError }) } }
        : { text: "Saved. Both models answered." });
    });
  }

  const input = (id: string, field: (typeof FIELDS)[number]) => ({
    ...plainInput, id, value: form[field], disabled: busy !== null, "aria-invalid": !!errors[field] || undefined,
    onChange: (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value }),
  });

  return <ServerForm formRef={formRef} id="assistant" busy={busy} message={message} action={form.enabled ? "Save and test" : "Save"} onSave={submit}>
    <SettingsField id="ai-enabled" label="Use the assistant">
      <Switch id="ai-enabled" className="md:mt-2" checked={form.enabled} disabled={busy !== null}
        onCheckedChange={enabled => setForm({ ...form, enabled })} />
    </SettingsField>
    <SettingsField id="ai-address" label="API address" hint="Any OpenAI-compatible provider." error={errors.baseUrl}>
      <Input {...input("ai-address", "baseUrl")} inputMode="url" aria-describedby="ai-address-help" />
    </SettingsField>
    <SecretField id="ai-key" label="API key" source={newAddress ? "none" : saved.apiKey} value={form.apiKey} error={errors.apiKey} disabled={busy !== null}
      hint={newAddress ? "Enter the key for this address, if it needs one."
        : saved.apiKey === "none" && !saved.ready ? "Add a key to turn the assistant on." : undefined}
      onChange={apiKey => setForm({ ...form, apiKey,
        // The first key is typed to turn it on, and until then the switch could not be on.
        enabled: form.enabled || (!form.apiKey && apiKey !== "" && !saved.enabled && saved.apiKey === "none") })} onRemove={() => submit(null)} />
    <SettingsField id="ai-ask-model" label="Model for questions" error={errors.askModel}>
      <Input {...input("ai-ask-model", "askModel")} />
    </SettingsField>
    <SettingsField id="ai-parse-model" label="Model for Log expense" error={errors.parseModel}>
      <Input {...input("ai-parse-model", "parseModel")} />
    </SettingsField>
    <SettingsField id="ai-tokens" label="Answer limit" hint="In tokens, with the model’s thinking. 1,000 is about 750 words." error={errors.answerTokens}>
      <Input {...input("ai-tokens", "answerTokens")} inputMode="numeric" aria-describedby="ai-tokens-help" />
    </SettingsField>
    <details open={more} onToggle={event => setMore(event.currentTarget.open)}>
      <summary className="focus-ring font-medium">More limits</summary>
      <div className="flex flex-col gap-5 pt-5">
        <SettingsField id="ai-effort" label="Thinking for Log expense" hint="More is slower and costs more.">
          <NativeSelect id="ai-effort" value={form.parseEffort} disabled={busy !== null} aria-describedby="ai-effort-help"
            onChange={event => setForm({ ...form, parseEffort: event.target.value })}>
            {Object.entries(EFFORTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect>
        </SettingsField>
        <SettingsField id="ai-timeout" label="Wait for a reply" hint="In seconds." error={errors.timeoutSeconds}>
          <Input {...input("ai-timeout", "timeoutSeconds")} inputMode="numeric" aria-describedby="ai-timeout-help" />
        </SettingsField>
        <SettingsField id="ai-rate" label="Requests a minute" hint="From one address. 0 means no limit." error={errors.perMinute}>
          <Input {...input("ai-rate", "perMinute")} inputMode="numeric" aria-describedby="ai-rate-help" />
        </SettingsField>
        <SettingsField id="ai-once" label="Requests at once" hint="0 means no limit." error={errors.atOnce}>
          <Input {...input("ai-once", "atOnce")} inputMode="numeric" aria-describedby="ai-once-help" />
        </SettingsField>
      </div>
    </details>
  </ServerForm>;
}
