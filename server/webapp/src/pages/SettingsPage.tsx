import { useEffect, useState } from "react";
import { ChevronDown, Copy, Plus } from "lucide-react";

import { API_KEY_SCOPES, useApiKeys, useCreateApiKey, useRevokeApiKey, type ApiKey, type ApiKeyScope } from "@/api/apiKeys";
import { SALARY_DAY_MAX, SALARY_DAY_MIN, useSalaryDay, useSetSalaryDay, useMonthPreview } from "@/api/settings";
import { api } from "@/lib/api";
import { PageHeader } from "@/components/PageHeader";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from "@/components/ui/field";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatPeriodRange } from "./overview/periodDates";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useSession } from "@/hooks/useSession";
import { ConnectionsPanel } from "./settings/ConnectionsPanel";
import { HouseholdPanel } from "./settings/HouseholdPanel";
import { SettingsField } from "./settings/SettingsField";

const SCOPE_HINTS: Record<ApiKeyScope, string> = {
  read: "Read the ledger.",
  write: "Change the ledger. Most apps need read too.",
};

function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <div className="flex max-w-180 flex-col gap-6">
        <LoginPanel />
        <HouseholdPanel />
        <ConnectionsPanel />
        <ApiKeysPanel />
        <Collapsible className="flex flex-col gap-4">
          <CollapsibleTrigger render={<Button variant="outline" className="self-start" />}>
            Advanced <ChevronDown aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent><MonthStartPanel /></CollapsibleContent>
        </Collapsible>
      </div>
    </>
  );
}

function parseSalaryDay(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const day = Number(trimmed);
  return day >= SALARY_DAY_MIN && day <= SALARY_DAY_MAX ? day : null;
}

function MonthStartPanel() {
  const salaryDay = useSalaryDay();
  const save = useSetSalaryDay();
  const [value, setValue] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    if (salaryDay.data !== undefined) setValue(String(salaryDay.data));
  }, [salaryDay.data]);

  const day = parseSalaryDay(value);
  const [previewDay, setPreviewDay] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setPreviewDay(day), 250);
    return () => clearTimeout(timer);
  }, [day]);
  const preview = useMonthPreview(previewDay);
  const error = submitted && day === null ? `Enter a whole number from ${SALARY_DAY_MIN} to ${SALARY_DAY_MAX}.` : "";

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setFailure("");
    if (day === null || previewDay !== day || !preview.data || preview.isFetching || preview.isError) return;
    save.mutate(day, {
      onSuccess: () => {
        setSubmitted(false);
        toast.add({ title: "Month start day saved.", type: "success" });
      },
      onError: (err) => setFailure(err instanceof Error ? err.message : "Could not save the month start day. Try again."),
    });
  }

  return (
    <Card aria-labelledby="month-start-heading" className="pb-3">
      <CardHeader>
        <CardTitle><h2 id="month-start-heading">Month start day</h2></CardTitle>
        <CardDescription>Applies to spending, budgets, carryover and monthly reports. Choose 1 to start on the first.</CardDescription>
      </CardHeader>
      {salaryDay.isPending ? (
        <CardContent><Skeleton role="status" aria-label="Loading month start day" className="h-8 w-full" /></CardContent>
      ) : salaryDay.isError ? (
        <CardContent><ErrorState title="Could not load the month start day." message={salaryDay.error.message} onRetry={() => void salaryDay.refetch()} /></CardContent>
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col gap-6">
          <CardContent>
            <FieldGroup>
              <SettingsField id="month-start-day" label="Month starts on" hint="Choose a day from 1 to 28." error={error}>
                <Input id="month-start-day" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!error || undefined} aria-describedby={error ? "month-start-day-help month-start-day-error" : "month-start-day-help"} />
              </SettingsField>
              {day !== null ? previewDay !== day || preview.isPending ? <p role="status">Loading month dates…</p>
                : preview.isError ? <ErrorState title="Could not preview month dates." message={preview.error.message} onRetry={() => void preview.refetch()} />
                : preview.data ? <div role="status" className="flex flex-col gap-1 text-sm text-muted-foreground">
                  <p>This month: {formatPeriodRange(preview.data.startDate, preview.data.endDate)}</p>
                  <p>Saved assignments keep their month names and amounts. Changing this day changes their spending and carryover windows.</p>
                  <p>Next month: {formatPeriodRange(preview.data.next.startDate, preview.data.next.endDate)}</p>
                </div> : null : null}
              {failure ? <FieldError role="alert">{failure}</FieldError> : null}
            </FieldGroup>
          </CardContent>
          <CardFooter className="justify-end border-t [.border-t]:pt-3">
            <Button type="submit" disabled={save.isPending || (day !== null && (previewDay !== day || !preview.data || preview.isFetching || preview.isError))}>{save.isPending ? "Saving…" : "Save month start day"}</Button>
          </CardFooter>
        </form>
      )}
    </Card>
  );
}

function ApiKeysPanel() {
  const keys = useApiKeys();
  const showTable = useMediaQuery("(min-width: 768px)");
  const [createOpen, setCreateOpen] = useState(false);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  return (
    <Card aria-labelledby="keys-heading">
      <CardHeader>
        <CardTitle><h2 id="keys-heading">API keys</h2></CardTitle>
        <CardDescription>Give each connected app its own key.</CardDescription>
        <CardAction><Button onClick={() => setCreateOpen(true)}>
          <Plus data-icon="inline-start" aria-hidden="true" />
          Create key
        </Button></CardAction>
      </CardHeader>
      <CardContent>
        {keys.isPending ? (
          <div role="status" aria-label="Loading API keys" className="flex flex-col gap-2 px-4">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : keys.isError ? (
          <div className="px-4">
            <ErrorState title="Could not load API keys." message={keys.error.message} onRetry={() => void keys.refetch()} />
          </div>
        ) : keys.data.length === 0 ? (
          <Empty>
            <EmptyDescription>No API keys yet.</EmptyDescription>
            <EmptyDescription>Use Create key above to add one.</EmptyDescription>
          </Empty>
        ) : !showTable ? (
          <ul className="divide-y" aria-label="API keys">
            {keys.data.map((key) => (
              <li key={key.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 font-medium wrap-anywhere">{key.name}</span>
                  {key.revoked ? <Badge variant="secondary">Revoked</Badge> : (
                    <Button size="sm" variant="ghost" onClick={() => setRevoking(key)} aria-label={`Revoke ${key.name}`}>Revoke</Button>
                  )}
                </div>
                <div role="group" className="flex flex-wrap gap-1" aria-label="Scopes">
                  {key.scopes.map((scope) => <Badge key={scope} variant="outline">{scope}</Badge>)}
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <dt className="text-muted-foreground">Created</dt><dd className="tabular-nums">{formatDay(key.createdAt)}</dd>
                  <dt className="text-muted-foreground">Last used</dt><dd className="tabular-nums">{key.lastUsedAt === null ? "Never" : formatDay(key.lastUsedAt)}</dd>
                  <dt className="text-muted-foreground">Expires</dt><dd className="tabular-nums">{key.expiresAt === null ? "Never" : formatDay(key.expiresAt)}</dd>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Name</TableHead>
                <TableHead>Scopes</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="pr-4 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.data.map((key) => (
                <TableRow key={key.id} className={key.revoked ? "text-muted-foreground" : undefined}>
                  <TableCell className="pl-4 font-medium">{key.name}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {key.scopes.map((scope) => (
                        <Badge key={scope} variant="outline">{scope}</Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="tabular-nums">{formatDay(key.createdAt)}</TableCell>
                  <TableCell className="tabular-nums">{key.lastUsedAt === null ? "Never" : formatDay(key.lastUsedAt)}</TableCell>
                  <TableCell className="tabular-nums">{key.expiresAt === null ? "Never" : formatDay(key.expiresAt)}</TableCell>
                  <TableCell className="pr-4 text-right">
                    {key.revoked ? (
                      <Badge variant="secondary">Revoked</Badge>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setRevoking(key)} aria-label={`Revoke ${key.name}`}>
                        Revoke
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <CreateApiKeyDialog open={createOpen} onOpenChange={setCreateOpen} />
      <RevokeApiKeyDialog apiKey={revoking} onClose={() => setRevoking(null)} />
    </Card>
  );
}

const MAX_NAME_LENGTH = 64;
const MAX_EXPIRY_DAYS = 365;

function parseExpiryDays(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const days = Number(trimmed);
  return days >= 1 && days <= MAX_EXPIRY_DAYS ? days : "invalid";
}

function CreateApiKeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const create = useCreateApiKey();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiKeyScope[]>(["read"]);
  const [expiry, setExpiry] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState("");
  const [secret, setSecret] = useState<string | null>(null);

  const expiryDays = parseExpiryDays(expiry);
  const nameError = !submitted ? "" : !name.trim() ? "Enter a name." : name.trim().length > MAX_NAME_LENGTH ? `Use at most ${MAX_NAME_LENGTH} characters.` : "";
  const scopeError = submitted && scopes.length === 0 ? "Choose at least one scope." : "";
  const expiryError = submitted && expiryDays === "invalid" ? `Enter 1 to ${MAX_EXPIRY_DAYS} days, or leave it empty.` : "";

  function reset() {
    setName("");
    setScopes(["read"]);
    setExpiry("");
    setSubmitted(false);
    setFailure("");
    setSecret(null);
    create.reset();
  }

  function close(next: boolean) {
    if (create.isPending) return;
    onOpenChange(next);
    if (!next) reset();
  }

  // A write key that cannot read is useless, so write implies read.
  function toggle(scope: ApiKeyScope, checked: boolean) {
    if (scope === "write") setScopes(checked ? ["read", "write"] : ["read"]);
    else setScopes(checked ? ["read"] : []);
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setFailure("");
    if (!name.trim() || name.trim().length > MAX_NAME_LENGTH || scopes.length === 0 || expiryDays === "invalid") return;
    create.mutate(
      expiryDays === null ? { name: name.trim(), scopes } : { name: name.trim(), scopes, expiresInDays: expiryDays },
      {
        onSuccess: (result) => setSecret(result.secret),
        onError: (err) => setFailure(err instanceof Error ? err.message : "Could not create the API key. Try again."),
      },
    );
  }

  async function copySecret(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.add({ title: "API key copied.", type: "success" });
    } catch {
      toast.add({ title: "Could not copy. Select the API key and copy it.", type: "error" });
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="flex max-h-9/10 flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        {secret ? (
          <>
            <DialogHeader className="shrink-0 px-6 pt-6 pb-4 pr-12">
              <DialogTitle>Copy the API key</DialogTitle>
              <DialogDescription>Paste it into the app that uses it.</DialogDescription>
            </DialogHeader>
            <FieldGroup className="min-h-0 overflow-y-auto px-6 pb-6">
              <Alert variant="destructive">
                <AlertDescription>This API key does not show again. Copy it now.</AlertDescription>
              </Alert>
              <SettingsField id="api-key-secret" label="API key">
                <div className="flex gap-2">
                  <Input id="api-key-secret" readOnly value={secret} className="font-mono" onFocus={(e) => e.currentTarget.select()} />
                  <Button type="button" variant="outline" onClick={() => void copySecret(secret)}>
                    <Copy data-icon="inline-start" aria-hidden="true" />
                    Copy
                  </Button>
                </div>
              </SettingsField>
            </FieldGroup>
            <DialogFooter className="shrink-0 flex-row justify-end border-t px-6 py-3">
              <Button type="button" onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="shrink-0 px-6 pt-6 pb-4 pr-12">
              <DialogTitle>Create API key</DialogTitle>
              <DialogDescription>One key per app. Give it only the scopes it needs.</DialogDescription>
            </DialogHeader>
            <form onSubmit={submit} noValidate className="flex min-h-0 flex-col overflow-hidden">
              <FieldGroup className="min-h-0 overflow-y-auto px-6 pb-6">
                <SettingsField id="api-key-name" label="Name" error={nameError}>
                  <Input
                    id="api-key-name"
                    placeholder="MCP agent"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    aria-invalid={nameError ? true : undefined}
                    aria-describedby={nameError ? "api-key-name-error" : undefined}
                  />
                </SettingsField>
                <SettingsField id="api-key-scopes" label="Scopes" hint="MCP hosts and the CLI need read and write." error={scopeError} staticLabel>
                  <FieldSet aria-labelledby="api-key-scopes-label" aria-describedby={scopeError ? "api-key-scopes-help api-key-scopes-error" : "api-key-scopes-help"}>
                    <FieldGroup data-slot="checkbox-group">
                      {API_KEY_SCOPES.map((scope) => (
                        <Field orientation="horizontal" key={scope}>
                          <Checkbox
                            id={`api-key-scope-${scope}`}
                            checked={scopes.includes(scope)}
                            onCheckedChange={(checked) => toggle(scope, checked)}
                          />
                          <FieldContent>
                            <FieldLabel htmlFor={`api-key-scope-${scope}`} className="font-mono">{scope}</FieldLabel>
                            <FieldDescription>{SCOPE_HINTS[scope]}</FieldDescription>
                          </FieldContent>
                        </Field>
                      ))}
                    </FieldGroup>
                  </FieldSet>
                </SettingsField>
                <SettingsField id="api-key-expiry" label="Expires after (days)" hint="Leave empty for a key that does not expire." error={expiryError}>
                  <Input
                    id="api-key-expiry"
                    inputMode="numeric"
                    placeholder="Never"
                    value={expiry}
                    onChange={(e) => setExpiry(e.target.value)}
                    aria-invalid={expiryError ? true : undefined}
                    aria-describedby={expiryError ? "api-key-expiry-help api-key-expiry-error" : "api-key-expiry-help"}
                  />
                </SettingsField>
                {failure ? <FieldError role="alert">{failure}</FieldError> : null}
              </FieldGroup>
              <DialogFooter className="shrink-0 flex-row justify-end border-t px-6 py-3">
                <Button type="button" variant="ghost" onClick={() => close(false)}>Cancel</Button>
                <Button type="submit" disabled={create.isPending}>{create.isPending ? "Creating…" : "Create"}</Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RevokeApiKeyDialog({ apiKey, onClose }: { apiKey: ApiKey | null; onClose: () => void }) {
  const revoke = useRevokeApiKey();
  const [failure, setFailure] = useState("");

  function close() {
    if (revoke.isPending) return;
    setFailure("");
    onClose();
  }

  function confirm(target: ApiKey) {
    setFailure("");
    revoke.mutate(target.id, {
      onSuccess: () => {
        toast.add({ title: `Revoked ${target.name}.`, type: "success" });
        onClose();
      },
      onError: (err) => setFailure(err instanceof Error ? err.message : "Could not revoke the API key. Try again."),
    });
  }

  return (
    <AlertDialog open={apiKey !== null} onOpenChange={(next) => (next ? undefined : close())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke {apiKey?.name}?</AlertDialogTitle>
          <AlertDialogDescription>Apps that use it stop working at once. You cannot undo this.</AlertDialogDescription>
        </AlertDialogHeader>
        {failure ? <FieldError role="alert">{failure}</FieldError> : null}
        <AlertDialogFooter className="flex-row justify-end border-t pt-4">
          <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={revoke.isPending} onClick={() => apiKey && confirm(apiKey)}>
            {revoke.isPending ? "Revoking…" : "Revoke"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function LoginPanel() {
  const { session, logOutEverywhere } = useSession();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  if (session.kind !== "signedIn") return null;
  const { user } = session;

  async function confirm() {
    setPending(true);
    setFailure("");
    try {
      await logOutEverywhere();
    } catch (err) {
      setPending(false);
      setFailure(err instanceof Error ? err.message : "Could not log out everywhere. Try again.");
    }
  }

  return (
    <Card aria-labelledby="login-heading" className="pb-3">
      <CardHeader>
        <CardTitle><h2 id="login-heading">Your account</h2></CardTitle>
        <CardDescription>Manage your password and signed-in browsers.</CardDescription>
      </CardHeader>
      <ChangePasswordForm username={user.username} onLogOut={() => { setFailure(""); setConfirming(true); }} />
      <AlertDialog open={confirming} onOpenChange={(next) => (pending ? undefined : setConfirming(next))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Log out everywhere?</AlertDialogTitle>
            <AlertDialogDescription>Every browser logged in as {user.name} logs out, this one too.</AlertDialogDescription>
          </AlertDialogHeader>
          {failure ? <FieldError role="alert">{failure}</FieldError> : null}
          <AlertDialogFooter className="flex-row justify-end border-t pt-4">
            <Button type="button" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={pending} onClick={() => void confirm()}>
              {pending ? "Logging out…" : "Log out everywhere"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function ChangePasswordForm({ username, onLogOut }: { username: string; onLogOut: () => void }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);
  const currentError = !currentPassword ? "Enter your current password." : currentPassword.length > 128 ? "Use at most 128 characters." : "";
  const newError = !newPassword ? "Enter a new password." : newPassword.length < 8 || newPassword.length > 128 ? "Use 8 to 128 characters." : "";
  const confirmationError = !confirmation ? "Confirm your new password." : confirmation !== newPassword ? "Passwords do not match." : "";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setSaved(false);
    setFailure("");
    if (currentError || newError || confirmationError) return;
    setPending(true);
    try {
      await api.put("/api/v1/users/me/password", { currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmation("");
      setSubmitted(false);
      setSaved(true);
      setOpen(false);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Could not change the password. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-6">
      <CardContent>
        <FieldGroup>
          <SettingsField id="login-username" label="Username" staticLabel>
            <p id="login-username" aria-labelledby="login-username-label" className="break-words md:py-2">{username}</p>
          </SettingsField>
          {open ? <>
          <SettingsField id="current-password" label="Current password" error={submitted ? currentError : undefined}>
            <Input id="current-password" type="password" autoComplete="current-password" required aria-invalid={submitted && !!currentError || undefined} aria-describedby={submitted && currentError ? "current-password-error" : undefined} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} disabled={pending} />
          </SettingsField>
          <SettingsField id="new-password" label="New password" hint="Use 8 to 128 characters. Other browser sessions will end." hintId="password-help" error={submitted ? newError : undefined}>
            <Input id="new-password" type="password" autoComplete="new-password" required minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} aria-invalid={submitted && !!newError || undefined} aria-describedby={submitted && newError ? "password-help new-password-error" : "password-help"} disabled={pending} />
          </SettingsField>
          <SettingsField id="confirm-password" label="Confirm new password" error={submitted ? confirmationError : undefined}>
            <Input id="confirm-password" type="password" autoComplete="new-password" required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} aria-invalid={submitted && !!confirmationError || undefined} aria-describedby={submitted && confirmationError ? "confirm-password-error" : undefined} disabled={pending} />
          </SettingsField>
          {failure ? <FieldError role="alert">{failure}</FieldError> : null}
          </> : (
            <SettingsField id="login-password" label="Password" staticLabel>
              <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => { setSaved(false); setOpen(true); }}>Change password</Button>
            </SettingsField>
          )}
          {saved ? <p role="status">Password changed. Other browser sessions have ended.</p> : null}
        </FieldGroup>
      </CardContent>
      <CardFooter className="flex-wrap justify-end gap-2 border-t [.border-t]:pt-3">
        <Button type="button" variant="ghost" className={open ? "mr-auto" : undefined} onClick={onLogOut}>Log out everywhere</Button>
        {open ? <>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => { setOpen(false); setSubmitted(false); setFailure(""); }}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save password"}</Button>
        </> : null}
      </CardFooter>
    </form>
  );
}
