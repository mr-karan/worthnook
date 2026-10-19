import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "react-router";

import { useDocumentTitle } from "@/components/shell/documentTitle";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuthStatus } from "@/hooks/useAuthStatus";
import { useSession } from "@/hooks/useSession";
import { ApiError, authApi } from "@/lib/api";
import {
  answerLost,
  confirmationError,
  DISPLAY_NAME_HINT,
  displayNameError,
  PASSWORD_HINT,
  passwordError,
  savedUsernameNotice,
  serverFieldError,
  USERNAME_HINT,
  usernameError,
  type LoginFieldErrors,
} from "@/lib/loginFields";

type Outcome =
  | { kind: "editing" }
  | { kind: "sending" }
  | { kind: "uncertain"; username: string }
  | { kind: "claimed"; username: string }
  | { kind: "created"; username: string };

export function SetupPage() {
  useDocumentTitle("Set up Worthnook");
  const status = useAuthStatus();
  const { session, logIn } = useSession();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<LoginFieldErrors>({});
  const [failure, setFailure] = useState("");
  const [outcome, setOutcome] = useState<Outcome>({ kind: "editing" });

  const errors: LoginFieldErrors = submitted ? {
    username: usernameError(username) ?? serverErrors.username,
    name: displayNameError(name) ?? serverErrors.name,
    password: passwordError(password) ?? serverErrors.password,
    confirmation: confirmationError(password, confirmation),
  } : serverErrors;

  function forgetSecrets() {
    setPassword("");
    setConfirmation("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (outcome.kind === "sending" || outcome.kind === "uncertain") return;
    setSubmitted(true);
    setServerErrors({});
    setFailure("");
    if (usernameError(username) || displayNameError(name) || passwordError(password) || confirmationError(password, confirmation)) return;
    const login = { username: username.trim(), password };
    setOutcome({ kind: "sending" });
    forgetSecrets();
    try {
      await authApi.setup({ username: login.username, name: name.trim(), password: login.password });
    } catch (error) {
      await settleRefusal(error, login.username);
      return;
    }
    setSubmitted(false);
    await client.invalidateQueries({ queryKey: ["auth", "status"] });
    try {
      await logIn(login.username, login.password);
      navigate("/overview", { replace: true });
    } catch {
      setOutcome({ kind: "created", username: login.username });
    }
  }

  async function settleRefusal(error: unknown, entered: string) {
    if (answerLost(error)) {
      setSubmitted(false);
      setOutcome({ kind: "uncertain", username: entered });
      await refreshSetup(entered);
      return;
    }
    if (error instanceof ApiError && error.status === 409) {
      await client.invalidateQueries({ queryKey: ["auth", "status"] });
      setOutcome({ kind: "claimed", username: entered });
      return;
    }
    setOutcome({ kind: "editing" });
    setSubmitted(false);
    const fieldErrors = serverFieldError(error);
    if (fieldErrors) setServerErrors(fieldErrors);
    else setFailure(error instanceof Error ? error.message : "Could not create the admin. Try again.");
  }

  async function refreshSetup(entered: string) {
    const latest = await status.refetch();
    if (latest.isSuccess && latest.data.setupRequired === false) {
      setOutcome({ kind: "claimed", username: entered });
      setFailure("");
    } else {
      setFailure(latest.isError ? "Could not refresh the status. Check the connection, then refresh again." : "");
    }
  }

  function logInAs(entered: string) {
    navigate("/login", { state: { username: entered } });
  }

  const describedBy = (id: string, hint: boolean, error: string | undefined, notice?: string) =>
    [hint ? `${id}-help` : "", notice ? `${id}-saved` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const usernameNotice = savedUsernameNotice(username);

  const sending = outcome.kind === "sending";
  if (outcome.kind === "editing" && status.isSuccess && !status.data.setupRequired) {
    return <Navigate to={session.kind === "signedIn" ? "/overview" : "/login"} replace />;
  }
  let body: React.ReactNode;
  if (outcome.kind === "uncertain") {
    body = (
      <div className="flex flex-col gap-4">
        <Alert role="status">
          <AlertTitle>Setup outcome is unknown.</AlertTitle>
          <AlertDescription>The server did not answer. Setup may still finish. Refresh the status or try to log in as {outcome.username}.</AlertDescription>
        </Alert>
        {failure ? <FieldError role="alert">{failure}</FieldError> : null}
        <Button type="button" variant="outline" disabled={status.isFetching} onClick={() => void refreshSetup(outcome.username)}>Refresh status</Button>
        <Button type="button" onClick={() => logInAs(outcome.username)}>Log in</Button>
      </div>
    );
  } else if (outcome.kind === "claimed" || outcome.kind === "created") {
    body = (
      <div className="flex flex-col gap-4">
        <Alert role="status">
          <AlertTitle>{outcome.kind === "created" ? "Your admin account is ready." : "This Worthnook already has an admin."}</AlertTitle>
          <AlertDescription>
            {outcome.kind === "created"
              ? `Log in as ${outcome.username} to continue.`
              : `If you just set it up, log in as ${outcome.username}. Otherwise ask the admin for an account.`}
          </AlertDescription>
        </Alert>
        <Button type="button" onClick={() => logInAs(outcome.username)}>Log in</Button>
      </div>
    );
  } else if (!sending && status.isPending) {
    body = (
      <div aria-label="Loading" className="flex flex-col gap-3">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  } else if (!sending && status.isError) {
    body = <ErrorState title="Could not reach the server." message={status.error.message} onRetry={() => void status.refetch()} />;
  } else {
    body = (
      <form onSubmit={(event) => void submit(event)} noValidate>
        <FieldGroup>
          <Field data-invalid={errors.username ? true : undefined}>
            <FieldLabel htmlFor="setup-username">Username</FieldLabel>
            <Input id="setup-username" autoComplete="username" autoCapitalize="none" spellCheck={false}
              value={username} onChange={(e) => setUsername(e.target.value)} disabled={sending}
              aria-invalid={errors.username ? true : undefined} aria-describedby={describedBy("setup-username", true, errors.username, usernameNotice)} />
            <FieldDescription id="setup-username-help">{USERNAME_HINT}</FieldDescription>
            {usernameNotice ? <FieldDescription id="setup-username-saved">{usernameNotice}</FieldDescription> : null}
            {errors.username ? <FieldError id="setup-username-error">{errors.username}</FieldError> : null}
          </Field>
          <Field data-invalid={errors.name ? true : undefined}>
            <FieldLabel htmlFor="setup-name">Display name</FieldLabel>
            <Input id="setup-name" autoComplete="name"
              value={name} onChange={(e) => setName(e.target.value)} disabled={sending}
              aria-invalid={errors.name ? true : undefined} aria-describedby={describedBy("setup-name", true, errors.name)} />
            <FieldDescription id="setup-name-help">{DISPLAY_NAME_HINT}</FieldDescription>
            {errors.name ? <FieldError id="setup-name-error">{errors.name}</FieldError> : null}
          </Field>
          <Field data-invalid={errors.password ? true : undefined}>
            <FieldLabel htmlFor="setup-password">Password</FieldLabel>
            <Input id="setup-password" type="password" autoComplete="new-password"
              value={password} onChange={(e) => setPassword(e.target.value)} disabled={sending}
              aria-invalid={errors.password ? true : undefined} aria-describedby={describedBy("setup-password", true, errors.password)} />
            <FieldDescription id="setup-password-help">{PASSWORD_HINT}</FieldDescription>
            {errors.password ? <FieldError id="setup-password-error">{errors.password}</FieldError> : null}
          </Field>
          <Field data-invalid={errors.confirmation ? true : undefined}>
            <FieldLabel htmlFor="setup-confirmation">Confirm password</FieldLabel>
            <Input id="setup-confirmation" type="password" autoComplete="new-password"
              value={confirmation} onChange={(e) => setConfirmation(e.target.value)} disabled={sending}
              aria-invalid={errors.confirmation ? true : undefined} aria-describedby={describedBy("setup-confirmation", false, errors.confirmation)} />
            {errors.confirmation ? <FieldError id="setup-confirmation-error">{errors.confirmation}</FieldError> : null}
          </Field>
          {failure ? <FieldError role="alert">{failure}</FieldError> : null}
          <Button type="submit" disabled={sending}>{sending ? "Creating admin…" : "Create admin"}</Button>
        </FieldGroup>
      </form>
    );
  }

  return (
    <main id="main-content" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-16">
      <Card variant="surface">
        <CardHeader>
          <CardTitle>
            <h1 className="font-heading text-xl font-semibold">Set up Worthnook</h1>
          </CardTitle>
          <CardDescription>Create your admin account to get started. You can add your household in Settings → People.</CardDescription>
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
    </main>
  );
}
