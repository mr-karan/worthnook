import { useState, type ReactNode, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, formErrors } from "@/lib/api";
import { useFirstInvalid } from "@/lib/keepFocus";
import { SettingsField } from "./SettingsField";

const path = "/api/v1/auth/server";

/** Where a key comes from. The server never sends the key itself. */
export type KeySource = "saved" | "server" | "none";
export interface ServerSettings {
  assistant: {
    enabled: boolean; ready: boolean; baseUrl: string; apiKey: KeySource; askModel: string; parseModel: string;
    answerTokens: number; timeoutSeconds: number; parseEffort: string; perMinute: number; atOnce: number;
  };
  alerts: { enabled: boolean; botToken: KeySource; chatId: string };
  backups: { intervalHours: number; keep: number; lastAt: number | null; failure?: { at: number; reason: string } };
}

/** Loads the settings an owner can change, then draws the form with them. */
export function ServerCard({ userId, id, title, description, children }: {
  userId: string; id: string; title: string; description: string | ((data?: ServerSettings) => string);
  children: (data: ServerSettings) => ReactNode;
}) {
  const query = useQuery({
    queryKey: ["access", userId, path],
    queryFn: ({ signal }) => api.get<ServerSettings>(path, signal),
    retry: false,
  });
  return <Card aria-labelledby={`${id}-heading`}>
    <CardHeader>
      <CardTitle><h2 id={`${id}-heading`}>{title}</h2></CardTitle>
      <CardDescription>{typeof description === "string" ? description : description(query.data)}</CardDescription>
    </CardHeader>
    {query.isPending ? <CardContent><Skeleton role="status" aria-label="Loading settings" className="h-24 w-full" /></CardContent>
      : query.isLoadingError ? <CardContent><ErrorState title="Could not load the settings." message={query.error.message} onRetry={() => void query.refetch()} /></CardContent>
        : children(query.data)}
  </Card>;
}

type Errors<F extends string> = Partial<Record<F, string>>;
type Message = { text: string; failed?: boolean };
type Outcome<F extends string> = Message & { errors?: Errors<F> };

/** Saves one part, then runs its test. Typed keys stay out of the query cache. */
export function useServerForm<F extends string>(userId: string, part: keyof ServerSettings, fields: readonly F[]) {
  const client = useQueryClient();
  const [busy, setBusy] = useState<"saving" | "testing" | null>(null);
  const [errors, setErrors] = useState<Errors<F>>({});
  const [message, setMessage] = useState<Message | null>(null);

  const { form: formRef, focusInvalid } = useFirstInvalid();
  const mark = (next: Errors<F>) => {
    setErrors(next);
    if (Object.keys(next).length > 0) focusInvalid();
  };

  async function save(body: object, invalid: Errors<F>, saved: (next: ServerSettings) => Promise<Outcome<F>> | Outcome<F> | null) {
    setMessage(null);
    mark(invalid);
    if (Object.keys(invalid).length > 0) return;
    setBusy("saving");
    try {
      const next = await api.put<ServerSettings>(`${path}/${part}`, body);
      client.setQueryData(["access", userId, path], next);
      void client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
      const result = saved(next);
      if (result instanceof Promise) setBusy("testing");
      const outcome = await result;
      mark(outcome?.errors ?? {});
      setMessage(outcome);
    } catch (error) {
      const refused = formErrors(error, Object.fromEntries(fields.map(field => [field, field])) as Record<F, F>, "Could not save. Try again.");
      mark(refused.fields);
      setMessage(refused.form ? { text: refused.form, failed: true } : null);
    } finally {
      setBusy(null);
    }
  }
  const test = <T,>() => api.post<T>(`${path}/${part}/test`);
  return { busy, errors, message, save, test, formRef };
}

export function ServerForm({ formRef, id, busy, message, action, onSave, children }: {
  formRef: RefObject<HTMLFormElement | null>;
  /** The id of the ServerCard around it, whose heading names the form. */
  id: string;
  busy: "saving" | "testing" | null; message: Message | null; action: string; onSave: () => void; children: ReactNode;
}) {
  return <form ref={formRef} aria-labelledby={`${id}-heading`} noValidate className="flex flex-col gap-6" onSubmit={event => { event.preventDefault(); onSave(); }}>
    <CardContent>
      <FieldGroup>
        {children}
        {message && (message.failed ? <FieldError role="alert">{message.text}</FieldError> : <p role="status">{message.text}</p>)}
      </FieldGroup>
    </CardContent>
    <CardFooter className="justify-end border-t">
      <Button type="submit" disabled={busy !== null}>{busy === "saving" ? "Saving…" : busy === "testing" ? "Testing…" : action}</Button>
    </CardFooter>
  </form>;
}

export const plainInput = { autoCapitalize: "none", autoComplete: "off", spellCheck: false } as const;

export function SecretField({ id, label, hint, error, source, value, disabled, onChange, onRemove }: {
  id: string; label: string; hint?: string; error?: string; source: KeySource; value: string; disabled: boolean;
  onChange: (value: string) => void; onRemove: () => void;
}) {
  return <SettingsField id={id} label={label} hint={hint} error={error}>
    <div className="flex gap-2">
      {/* Masked text, because a password field makes password managers offer to save a login. */}
      <Input id={id} {...plainInput} className="[-webkit-text-security:disc]" value={value} disabled={disabled}
        aria-invalid={!!error || undefined} aria-describedby={hint ? `${id}-help` : undefined}
        placeholder={{ saved: "Saved", server: "Set on the server", none: "" }[source]} onChange={event => onChange(event.target.value)} />
      {source === "saved" && <Button type="button" variant="outline" disabled={disabled} onClick={onRemove}>Remove</Button>}
    </div>
  </SettingsField>;
}

/** The message for a number outside its range, or undefined. */
export function numberError(value: string, min: number, max: number): string | undefined {
  return /^\d+$/.test(value.trim()) && Number(value) >= min && Number(value) <= max ? undefined : `Enter a whole number from ${min} to ${max}.`;
}
