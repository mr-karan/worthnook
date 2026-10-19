import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";

import { adminUsersApi, useAdminUsers, type UserLogin, type UserRole } from "@/api/adminUsers";
import { qk } from "@/api/keys";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useSession } from "@/hooks/useSession";
import { ApiError, UNAUTHORIZED_EVENT } from "@/lib/api";
import {
  answerLost,
  confirmationError,
  DISPLAY_NAME_HINT,
  displayNameError,
  PASSWORD_HINT,
  passwordError,
  savedUsername,
  savedUsernameNotice,
  serverFieldError,
  USERNAME_HINT,
  usernameError,
  type LoginFieldErrors,
} from "@/lib/loginFields";
import { SettingsField } from "./SettingsField";

const ROLE_CHOICES: ReadonlyArray<{ role: UserRole; label: string; hint: string }> = [
  { role: "member", label: "Member", hint: "Records spending and edits transactions." },
  { role: "admin", label: "Admin", hint: "Does the same, and also adds people, renames them and resets passwords." },
];

function isAdminRequired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.details?.code === "admin_required";
}

export function HouseholdPanel() {
  const users = useAdminUsers();
  const { session } = useSession();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<UserLogin | null>(null);
  const [resetting, setResetting] = useState<UserLogin | null>(null);
  const memberOnly = isAdminRequired(users.error);
  const selfId = session.kind === "signedIn" ? session.user.id : null;

  return (
    <Card aria-labelledby="people-heading">
      <CardHeader>
        <CardTitle><h2 id="people-heading">People</h2></CardTitle>
        <CardDescription>Everyone shares the ledger. Admins also manage accounts.</CardDescription>
        {users.isSuccess ? (
          <CardAction>
            <Button onClick={() => setAdding(true)}>
              <UserPlus data-icon="inline-start" aria-hidden="true" />
              Add person
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {users.isPending ? (
          <div role="status" aria-label="Loading people" className="flex flex-col gap-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : memberOnly ? (
          <p className="text-sm text-muted-foreground">Only an admin adds people, renames them or resets passwords. Ask an admin of this household.</p>
        ) : users.isError ? (
          <ErrorState title="Could not load people." message={users.error.message} onRetry={() => void users.refetch()} />
        ) : (
          <ul className="divide-y" aria-label="People">
            {users.data.map((user) => (
              <li key={user.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium wrap-anywhere">{user.name}</span>
                    {user.id === selfId ? <span className="text-sm text-muted-foreground">(you)</span> : null}
                    <Badge variant={user.role === "admin" ? "secondary" : "outline"}>{user.role === "admin" ? "Admin" : "Member"}</Badge>
                    {user.canLogIn ? null : <Badge variant="outline">Cannot log in</Badge>}
                  </p>
                  <p className="text-sm text-muted-foreground wrap-anywhere">{user.username}</p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setRenaming(user)} aria-label={`Rename ${user.name}`}>Rename</Button>
                  <Button size="sm" variant="outline" onClick={() => setResetting(user)} aria-label={`Reset password for ${user.name}`}>Reset password</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <AddPersonDialog open={adding} onClose={() => setAdding(false)} onReset={(user) => setResetting(user)} />
      <RenameDialog key={`rename-${renaming?.id ?? ""}`} user={renaming} onClose={() => setRenaming(null)} />
      <ResetPasswordDialog key={`reset-${resetting?.id ?? ""}`} user={resetting} isSelf={resetting !== null && resetting.id === selfId} onClose={() => setResetting(null)} />
    </Card>
  );
}

function useReadPeople() {
  const client = useQueryClient();
  return async (): Promise<UserLogin[] | undefined> => {
    try {
      await client.refetchQueries({ queryKey: qk.adminUsers, exact: true }, { throwOnError: true });
    } catch {
      return undefined;
    }
    return client.getQueryData<UserLogin[]>(qk.adminUsers);
  };
}

function useRefreshPeople() {
  const client = useQueryClient();
  return async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: qk.adminUsers }),
      client.invalidateQueries({ queryKey: qk.users }),
    ]);
  };
}

function DialogFrame({ open, title, description, pending, submitDisabled = false, onClose, onSubmit, submitLabel, pendingLabel, children }: {
  open: boolean;
  title: string;
  description: string;
  pending: boolean;
  submitDisabled?: boolean;
  onClose: () => void;
  onSubmit: () => void;
  submitLabel: string;
  pendingLabel: string;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent className="flex max-h-9/10 flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-4 pr-12">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); onSubmit(); }} noValidate className="flex min-h-0 flex-col overflow-hidden">
          <FieldGroup className="min-h-0 overflow-y-auto px-6 pb-6">{children}</FieldGroup>
          <DialogFooter className="shrink-0 flex-row justify-end border-t px-6 py-3">
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending || submitDisabled}>{pending ? pendingLabel : submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function describedBy(id: string, hint: boolean, error: string | undefined, notice?: string): string | undefined {
  return [hint ? `${id}-help` : "", notice ? `${id}-saved` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
}

/** The username field with the stored form shown live under it, so a trim or
 *  lowercase never changes a login without saying so. */
function UsernameInput({ id, value, disabled, error, onChange }: {
  id: string; value: string; disabled: boolean; error: string | undefined; onChange: (value: string) => void;
}) {
  const notice = savedUsernameNotice(value);
  return (
    <>
      <Input id={id} autoComplete="off" autoCapitalize="none" spellCheck={false} value={value} disabled={disabled}
        onChange={(event) => onChange(event.target.value)} aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, true, error, notice)} />
      {notice ? <FieldDescription id={`${id}-saved`}>{notice}</FieldDescription> : null}
    </>
  );
}

function PasswordFields({ prefix, password, confirmation, errors, pending, onPassword, onConfirmation }: {
  prefix: string;
  password: string;
  confirmation: string;
  errors: LoginFieldErrors;
  pending: boolean;
  onPassword: (value: string) => void;
  onConfirmation: (value: string) => void;
}) {
  return (
    <>
      <SettingsField id={`${prefix}-password`} label="Password" hint={PASSWORD_HINT} error={errors.password}>
        <Input id={`${prefix}-password`} type="password" autoComplete="new-password" value={password} disabled={pending}
          onChange={(event) => onPassword(event.target.value)} aria-invalid={errors.password ? true : undefined}
          aria-describedby={describedBy(`${prefix}-password`, true, errors.password)} />
      </SettingsField>
      <SettingsField id={`${prefix}-confirmation`} label="Confirm password" error={errors.confirmation}>
        <Input id={`${prefix}-confirmation`} type="password" autoComplete="new-password" value={confirmation} disabled={pending}
          onChange={(event) => onConfirmation(event.target.value)} aria-invalid={errors.confirmation ? true : undefined}
          aria-describedby={describedBy(`${prefix}-confirmation`, false, errors.confirmation)} />
      </SettingsField>
    </>
  );
}

type AddOutcome =
  | { kind: "editing" }
  | { kind: "uncertain"; username: string; observed: UserLogin | null };

function AddPersonDialog({ open, onClose, onReset }: { open: boolean; onClose: () => void; onReset: (user: UserLogin) => void }) {
  const readBack = useReadPeople();
  const refreshPeople = useRefreshPeople();
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<LoginFieldErrors>({});
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<AddOutcome>({ kind: "editing" });

  const errors: LoginFieldErrors = submitted ? {
    username: usernameError(username),
    name: displayNameError(name),
    password: passwordError(password),
    confirmation: confirmationError(password, confirmation),
  } : serverErrors;

  function close() {
    setUsername("");
    setName("");
    setRole("member");
    setPassword("");
    setConfirmation("");
    setSubmitted(false);
    setServerErrors({});
    setFailure("");
    setOutcome({ kind: "editing" });
    onClose();
  }

  async function inspectUsername(entered: string) {
    const people = await readBack();
    setOutcome({ kind: "uncertain", username: entered, observed: people?.find((person) => person.username === entered) ?? null });
    setFailure(people === undefined ? "Could not refresh the list. Check the connection, then refresh again." : "");
  }

  async function refreshObserved() {
    if (pending || outcome.kind !== "uncertain") return;
    setPending(true);
    await inspectUsername(outcome.username);
    setPending(false);
  }

  async function submit() {
    if (pending || outcome.kind !== "editing") return;
    setSubmitted(true);
    setServerErrors({});
    setFailure("");
    if (usernameError(username) || displayNameError(name) || passwordError(password) || confirmationError(password, confirmation)) return;
    const entered = { username: savedUsername(username), name: name.trim(), password, role };
    setPending(true);
    setPassword("");
    setConfirmation("");
    setSubmitted(false);
    try {
      const { user } = await adminUsersApi.add(entered);
      await refreshPeople();
      toast.add({ title: `Added ${user.name}.`, type: "success" });
      close();
    } catch (error) {
      if (answerLost(error)) {
        setOutcome({ kind: "uncertain", username: entered.username, observed: null });
        await inspectUsername(entered.username);
      } else {
        const fieldErrors = serverFieldError(error);
        if (fieldErrors) setServerErrors(fieldErrors);
        else setFailure(error instanceof Error ? error.message : "Could not add the person. Try again.");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogFrame open={open} title="Add person" description="Give them a username and a first password. They can change the password in Settings."
      pending={pending} submitDisabled={outcome.kind === "uncertain"} onClose={close} onSubmit={() => void submit()} submitLabel="Add person" pendingLabel="Adding…">
      {outcome.kind === "uncertain" ? (
        <div className="flex flex-col gap-3">
          {outcome.observed ? (
            <div role="status" aria-label="Observed person" className="flex flex-col gap-1 text-sm">
              <p>{outcome.username} now exists. We cannot tell whether this request created it or which password works.</p>
              <p className="font-medium wrap-anywhere">{outcome.observed.name}</p>
              <p>{outcome.observed.role === "admin" ? "Admin" : "Member"}. {outcome.observed.canLogIn ? "Has a login password." : "Cannot log in."}</p>
              <p className="text-muted-foreground wrap-anywhere">User id: {outcome.observed.id}</p>
              <Button type="button" variant="outline" disabled={pending} aria-label={`Reset password for ${outcome.observed.name}`}
                onClick={() => { if (outcome.observed) { const user = outcome.observed; close(); onReset(user); } }}>Reset password</Button>
            </div>
          ) : <p role="status" className="text-sm">The server did not answer. Adding {outcome.username} may still finish. Refresh the list before taking another action.</p>}
          <Button type="button" variant="outline" disabled={pending} onClick={() => void refreshObserved()}>Refresh list</Button>
        </div>
      ) : null}
      {outcome.kind === "editing" ? <>
      <SettingsField id="add-username" label="Username" hint={USERNAME_HINT} error={errors.username}>
        <UsernameInput id="add-username" value={username} disabled={pending} error={errors.username} onChange={setUsername} />
      </SettingsField>
      <SettingsField id="add-name" label="Display name" hint={DISPLAY_NAME_HINT} error={errors.name}>
        <Input id="add-name" autoComplete="off" value={name} disabled={pending}
          onChange={(event) => setName(event.target.value)} aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy("add-name", true, errors.name)} />
      </SettingsField>
      <SettingsField id="add-role" label="Role" hint="Both roles share the ledger." staticLabel>
        <FieldSet aria-labelledby="add-role-label" aria-describedby="add-role-help">
          <RadioGroup value={role} onValueChange={(value) => { if (value === "admin" || value === "member") setRole(value); }} disabled={pending}>
            {ROLE_CHOICES.map((choice) => (
              <Field orientation="horizontal" key={choice.role}>
                <RadioGroupItem id={`add-role-${choice.role}`} value={choice.role} />
                <FieldContent>
                  <FieldLabel htmlFor={`add-role-${choice.role}`}>{choice.label}</FieldLabel>
                  <FieldDescription>{choice.hint}</FieldDescription>
                </FieldContent>
              </Field>
            ))}
          </RadioGroup>
        </FieldSet>
      </SettingsField>
      <PasswordFields prefix="add" password={password} confirmation={confirmation} errors={errors} pending={pending}
        onPassword={setPassword} onConfirmation={setConfirmation} />
      </> : null}
      {failure ? <FieldError role="alert">{failure}</FieldError> : null}
    </DialogFrame>
  );
}

type RenameOutcome =
  | { kind: "editing" }
  | { kind: "uncertain"; change: { name: string; username?: string } };

function RenameDialog({ user, onClose }: { user: UserLogin | null; onClose: () => void }) {
  const readBack = useReadPeople();
  const refreshPeople = useRefreshPeople();
  const [username, setUsername] = useState(user?.username ?? "");
  const [name, setName] = useState(user?.name ?? "");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<LoginFieldErrors>({});
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<RenameOutcome>({ kind: "editing" });
  const locked = pending || outcome.kind === "uncertain";
  const errors: LoginFieldErrors = submitted ? {
    username: usernameError(username),
    name: displayNameError(name),
  } : serverErrors;

  async function inspectChange(change: Extract<RenameOutcome, { kind: "uncertain" }>["change"]) {
    if (user === null) return;
    const people = await readBack();
    const saved = people?.find((person) => person.id === user.id);
    if (saved && saved.name === change.name && (change.username === undefined || saved.username === change.username)) {
      toast.add({ title: `The list now shows ${saved.name}.`, type: "success" });
      onClose();
    } else {
      setFailure(people === undefined ? "Could not refresh the list. Check the connection, then refresh again." : "");
    }
  }

  async function refreshObserved() {
    if (pending || outcome.kind !== "uncertain") return;
    setPending(true);
    await inspectChange(outcome.change);
    setPending(false);
  }

  async function submit() {
    if (pending || user === null || outcome.kind !== "editing") return;
    setSubmitted(true);
    setServerErrors({});
    setFailure("");
    if (usernameError(username) || displayNameError(name)) return;
    const change = { name: name.trim(), username: savedUsername(username) };
    setPending(true);
    setSubmitted(false);
    try {
      const { user: renamed } = await adminUsersApi.rename(user.id, change);
      await refreshPeople();
      toast.add({ title: `Saved ${renamed.name}.`, type: "success" });
      onClose();
    } catch (error) {
      if (answerLost(error)) {
        setOutcome({ kind: "uncertain", change });
        await inspectChange(change);
      } else {
        const fieldErrors = serverFieldError(error);
        if (fieldErrors) setServerErrors(fieldErrors);
        else setFailure(error instanceof Error ? error.message : "Could not save the change. Try again.");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogFrame open={user !== null} title={`Rename ${user?.name ?? ""}`} description="The person keeps their sessions, API keys and history."
      pending={pending} submitDisabled={outcome.kind === "uncertain"} onClose={onClose} onSubmit={() => void submit()} submitLabel="Save" pendingLabel="Saving…">
      <SettingsField id="rename-username" label="Username" hint={USERNAME_HINT} error={errors.username}>
        <UsernameInput id="rename-username" value={username} disabled={locked} error={errors.username} onChange={setUsername} />
      </SettingsField>
      <SettingsField id="rename-name" label="Display name" hint={`${DISPLAY_NAME_HINT} A change applies to bank messages read after it.`} error={errors.name}>
        <Input id="rename-name" autoComplete="off" value={name} disabled={locked}
          onChange={(event) => setName(event.target.value)} aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy("rename-name", true, errors.name)} />
      </SettingsField>
      {outcome.kind === "uncertain" ? (
        <div className="flex flex-col gap-3">
          <p role="status" className="text-sm">The server did not answer. Renaming may still finish. Refresh the list to check the current values.</p>
          <Button type="button" variant="outline" disabled={pending} onClick={() => void refreshObserved()}>Refresh list</Button>
        </div>
      ) : null}
      {failure ? <FieldError role="alert">{failure}</FieldError> : null}
    </DialogFrame>
  );
}

function ResetPasswordDialog({ user, isSelf, onClose }: { user: UserLogin | null; isSelf: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<LoginFieldErrors>({});
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const errors: LoginFieldErrors = submitted ? {
    password: passwordError(password),
    confirmation: confirmationError(password, confirmation),
  } : serverErrors;

  function close() {
    setPassword("");
    setConfirmation("");
    onClose();
  }

  async function submit() {
    if (pending || user === null) return;
    setSubmitted(true);
    setServerErrors({});
    setFailure("");
    if (passwordError(password) || confirmationError(password, confirmation)) return;
    const entered = password;
    setPending(true);
    setPassword("");
    setConfirmation("");
    setSubmitted(false);
    try {
      await adminUsersApi.resetPassword(user.id, entered);
      if (isSelf) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      else await client.invalidateQueries({ queryKey: qk.adminUsers });
      toast.add({
        title: isSelf ? "Password reset. Log in with the new password." : `Password reset for ${user.name}. Their browsers are logged out.`,
        type: "success",
      });
      close();
    } catch (error) {
      if (answerLost(error)) {
        setFailure("The server did not answer, so the password may or may not have changed. Reset it again; doing so twice is safe.");
      } else {
        const fieldErrors = serverFieldError(error);
        if (fieldErrors) setServerErrors(fieldErrors);
        else setFailure(error instanceof Error ? error.message : "Could not reset the password. Try again.");
      }
    } finally {
      setPending(false);
    }
  }

  const description = isSelf
    ? "Every browser logged in as you logs out, this one too. Your API keys keep working."
    : `Every browser logged in as ${user?.name ?? ""} logs out. Their API keys keep working.`;

  return (
    <DialogFrame open={user !== null} title={isSelf ? "Reset your password" : `Reset password for ${user?.name ?? ""}`} description={description}
      pending={pending} onClose={close} onSubmit={() => void submit()} submitLabel="Reset password" pendingLabel="Resetting…">
      <PasswordFields prefix="reset" password={password} confirmation={confirmation} errors={errors} pending={pending}
        onPassword={setPassword} onConfirmation={setConfirmation} />
      {failure ? <FieldError role="alert">{failure}</FieldError> : null}
    </DialogFrame>
  );
}
