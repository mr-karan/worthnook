import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { api, formErrors } from "@/lib/api";
import { SettingsField } from "./SettingsField";

const path = "/api/v1/auth/ai";
const MIN_TOKENS = 500, MAX_TOKENS = 64_000;

export interface AiSettings {
  enabled: boolean;
  ready: boolean;
  baseUrl: string;
  key: "saved" | "server" | "none";
  askModel: string;
  parseModel: string;
  answerTokens: number;
}
type Field = "baseUrl" | "apiKey" | "askModel" | "parseModel" | "answerTokens";
const FIELDS: Record<Field, Field> = {
  baseUrl: "baseUrl", apiKey: "apiKey", askModel: "askModel", parseModel: "parseModel", answerTokens: "answerTokens",
};

export function AssistantPanel({ userId }: { userId: string }) {
  const query = useQuery({
    queryKey: ["access", userId, path],
    queryFn: ({ signal }) => api.get<AiSettings>(path, signal),
    retry: false,
  });
  return <Card aria-labelledby="assistant-heading" className="pb-3">
    <CardHeader>
      <CardTitle><h2 id="assistant-heading">Assistant</h2></CardTitle>
      <CardDescription>Answers questions and fills in Log expense. Ledger details go to the provider below.</CardDescription>
    </CardHeader>
    {query.isPending ? <CardContent><Skeleton role="status" aria-label="Loading settings" className="h-24 w-full" /></CardContent>
      : query.isError ? <CardContent><ErrorState title="Could not load the settings." message={query.error.message} onRetry={() => void query.refetch()} /></CardContent>
        : <AssistantForm initial={query.data} />}
  </Card>;
}

const fill = (saved: AiSettings) => ({
  enabled: saved.enabled, baseUrl: saved.baseUrl, apiKey: "",
  askModel: saved.askModel, parseModel: saved.parseModel, answerTokens: String(saved.answerTokens),
});

function AssistantForm({ initial }: { initial: AiSettings }) {
  const client = useQueryClient();
  const [saved, setSaved] = useState(initial);
  const [form, setForm] = useState(() => fill(initial));
  const [busy, setBusy] = useState<"saving" | "testing" | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);

  const newAddress = form.baseUrl.trim() !== saved.baseUrl;
  const keyHint = newAddress ? "Enter the key for this address, if it needs one."
    : saved.key === "none" && !saved.ready ? "Add a key to turn the assistant on." : undefined;

  async function save(removeKey = false) {
    const answerTokens = Number(form.answerTokens);
    setMessage(null);
    if (!Number.isInteger(answerTokens) || answerTokens < MIN_TOKENS || answerTokens > MAX_TOKENS) {
      setErrors({ answerTokens: "Enter a whole number from 500 to 64000." });
      return;
    }
    setErrors({});
    setBusy("saving");
    try {
      const { apiKey, ...rest } = form;
      const next = await api.put<AiSettings>(path, { ...rest, answerTokens, ...(removeKey ? { apiKey: null } : apiKey ? { apiKey } : {}) });
      setSaved(next);
      setForm(fill(next));
      void client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
      if (!next.ready) {
        setMessage({ text: "Saved. The assistant is off.", failed: false });
        return;
      }
      setBusy("testing");
      const test = await api.post<{ askError: string | null; parseError: string | null }>(path + "/test");
      setErrors({ askModel: test.askError ?? undefined, parseModel: test.parseError ?? undefined });
      setMessage(test.askError || test.parseError ? { text: "Saved, but the test failed.", failed: true }
        : { text: "Saved. Both models answered.", failed: false });
    } catch (error) {
      const refused = formErrors(error, FIELDS, "Could not save. Try again.");
      setErrors(refused.fields);
      setMessage(refused.form ? { text: refused.form, failed: true } : null);
    } finally {
      setBusy(null);
    }
  }

  const input = (id: string, field: Field) => ({
    id, value: form[field], disabled: busy !== null,
    "aria-invalid": !!errors[field] || undefined,
    onChange: (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value }),
  });
  const plain = { autoCapitalize: "none", autoComplete: "off", spellCheck: false } as const;

  return <form noValidate className="flex flex-col gap-6" onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }}>
    <CardContent>
      <FieldGroup>
        <SettingsField id="ai-enabled" label="Use the assistant">
          <Switch id="ai-enabled" className="md:mt-2" checked={form.enabled} disabled={busy !== null}
            onCheckedChange={enabled => setForm({ ...form, enabled })} />
        </SettingsField>
        <SettingsField id="ai-address" label="API address" hint="Any OpenAI-compatible provider." error={errors.baseUrl}>
          <Input {...input("ai-address", "baseUrl")} {...plain} inputMode="url" aria-describedby="ai-address-help" />
        </SettingsField>
        <SettingsField id="ai-key" label="API key" hint={keyHint} error={errors.apiKey}>
          <div className="flex gap-2">
            {/* Masked text, because a password field makes password managers offer to save a login. */}
            <Input {...input("ai-key", "apiKey")} {...plain} className="[-webkit-text-security:disc]" aria-describedby={keyHint ? "ai-key-help" : undefined}
              placeholder={newAddress ? "" : { saved: "Saved", server: "Set on the server", none: "" }[saved.key]} />
            {saved.key === "saved" && !newAddress && <Button type="button" variant="outline" disabled={busy !== null}
              onClick={() => void save(true)}>Remove</Button>}
          </div>
        </SettingsField>
        <SettingsField id="ai-ask-model" label="Model for questions" error={errors.askModel}>
          <Input {...input("ai-ask-model", "askModel")} {...plain} />
        </SettingsField>
        <SettingsField id="ai-parse-model" label="Model for Log expense" error={errors.parseModel}>
          <Input {...input("ai-parse-model", "parseModel")} {...plain} />
        </SettingsField>
        <SettingsField id="ai-tokens" label="Answer limit" hint="In tokens, with the model’s thinking. 1,000 is about 750 words." error={errors.answerTokens}>
          <Input {...input("ai-tokens", "answerTokens")} inputMode="numeric" autoComplete="off" aria-describedby="ai-tokens-help" />
        </SettingsField>
        {message && (message.failed ? <FieldError role="alert">{message.text}</FieldError> : <p role="status">{message.text}</p>)}
      </FieldGroup>
    </CardContent>
    <CardFooter className="justify-end border-t [.border-t]:pt-3">
      <Button type="submit" disabled={busy !== null}>
        {busy === "saving" ? "Saving…" : busy === "testing" ? "Testing…" : form.enabled ? "Save and test" : "Save"}
      </Button>
    </CardFooter>
  </form>;
}
