import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";

import { CurrencySelect } from "@/components/CurrencySelect";
import { useDocumentTitle } from "@/components/shell/documentTitle";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/hooks/useSession";
import { AUTH_STATUS_KEY } from "@/api/auth";
import { addPasskey, supportsPasskeys } from "@/api/passkeys";
import { RecoveryCodes } from "@/components/RecoveryCodes";
import { api, ApiError } from "@/lib/api";
import { useFirstInvalid } from "@/lib/keepFocus";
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
  | { kind: "created"; codes: string[]; currencyFailed: boolean }
  | { kind: "sending" }
  | { kind: "uncertain"; username: string }
  | { kind: "claimed"; username: string };

/** The new owner's own time zone, unless the server already has it under this or another name. */
function browserTimezone(server: string): { timezone?: string } {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return own && own !== Intl.DateTimeFormat("en", { timeZone: server }).resolvedOptions().timeZone ? { timezone: own } : {};
}

type Invite = { valid: true; role: string; invitedBy: string } | { valid: false; reason: "used" | "revoked" | "expired" | "unknown"; message: string };
type OpenInvite = Extract<Invite, { valid: true }> & { token: string };

export function InviteAcceptPage() {
  // Links from before 0.17.0 have the token in the path.
  const { token } = useParams();
  const hash = useLocation().hash.slice(1);
  return <Invitation key={token ?? hash} token={token ?? (hash || "none")} />;
}

function Invitation({ token }: { token: string }) {
  const [invite, setInvite] = useState<Invite>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { session } = useSession();
  useDocumentTitle("Join Worthnook");
  useEffect(() => {
    let left = false;
    api.post<Invite>("/api/v1/auth/invites/check", { token }).then(result => { if (!left) setInvite(result); }, () => { if (!left) setFailed(true); });
    return () => { left = true; };
  }, [token, attempt]);
  if (invite?.valid === false && invite.reason === "used" && session.kind === "signedIn") {
    return <main id="main-content" className="m-auto flex max-w-md flex-col items-start gap-4 p-6">
      <h1 className="display-title text-3xl">You’re already in</h1>
      <p>This invite link was already used, and you are logged in as {session.user.name}.</p>
      <Link className={buttonVariants()} to="/overview">Open Worthnook</Link>
    </main>;
  }
  if (invite?.valid) return <SetupPage invite={{ ...invite, token }} />;
  return <main id="main-content" className="m-auto flex max-w-md flex-col gap-4 p-6">
    <h1 className="display-title text-3xl">Join Worthnook</h1>
    {failed ? <ErrorState title="Could not check the invitation." message="Check your connection."
      onRetry={() => { setFailed(false); setAttempt(attempt + 1); }} /> :
      invite ? <><p>{invite.message}</p>
        <Link className="text-primary underline" to="/login">Log in</Link></> : <p role="status">Checking invitation…</p>}
  </main>;
}

function Onboarding({ codes, currencyFailed }: { codes: string[]; currencyFailed: boolean }) {
  const navigate = useNavigate();
  const [added, setAdded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function enroll() {
    setPending(true);
    setError("");
    try {
      await addPasskey();
      setAdded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Add your passkey later in Settings.");
    } finally {
      setPending(false);
    }
  }
  return <div className="flex flex-col gap-4">
    <RecoveryCodes codes={codes} />
    {currencyFailed && <FieldError role="alert">Could not set the currency. Choose it in Settings before you add an account.</FieldError>}
    {added ? <p role="status">Passkey added.</p> : supportsPasskeys() ?
      <Button type="button" size="wrap" className="justify-center" variant="outline" disabled={pending} onClick={enroll}>
        Add a passkey (fingerprint, face or PIN)
      </Button> : <p>You can add a passkey in Settings on a supported device.</p>}
    {error && <FieldError role="alert">{error}</FieldError>}
    <Button type="button" disabled={pending} onClick={() => navigate("/overview", { replace: true })}>Continue to Worthnook</Button>
  </div>;
}

export function SetupPage({ invite }: { invite?: OpenInvite }) {
  const title = invite ? "Join Worthnook" : "Set up Worthnook";
  useDocumentTitle(title);
  const { session, status, setUp } = useSession();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  // Empty keeps the currency the server started with.
  const [currency, setCurrency] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<LoginFieldErrors>({});
  const [failure, setFailure] = useState("");
  const [outcome, setOutcome] = useState<Outcome>({ kind: "editing" });

  const { form, focusInvalid } = useFirstInvalid();
  const sending = outcome.kind === "sending";
  const errors: LoginFieldErrors = submitted && !sending ? {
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
    if (usernameError(username) || displayNameError(name) || passwordError(password) || confirmationError(password, confirmation)) return focusInvalid();
    const login = { username: username.trim(), password };
    setOutcome({ kind: "sending" });
    forgetSecrets();
    try {
      const { recoveryCodes } = await setUp({ username: login.username, name: name.trim(), password: login.password }, invite?.token);
      const first = invite || !status.data ? {} : { ...(currency && { currencyCode: currency }), ...browserTimezone(status.data.timezone) };
      const currencyFailed = Object.keys(first).length > 0
        && await api.patch("/api/v1/settings", first).then(() => false, () => currency !== "");
      if (!invite) void client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
      setOutcome({ kind: "created", codes: recoveryCodes, currencyFailed });
    } catch (error) {
      await settleRefusal(error, login);
      return;
    }
    setSubmitted(false);
  }

  async function settleRefusal(error: unknown, { username: entered, password: typed }: { username: string; password: string }) {
    if (invite && answerLost(error)) {
      setSubmitted(false);
      setOutcome({ kind: "claimed", username: entered });
      return;
    }
    if (answerLost(error)) {
      setSubmitted(false);
      setOutcome({ kind: "uncertain", username: entered });
      await refreshSetup(entered);
      return;
    }
    if (!invite && error instanceof ApiError && error.status === 409) {
      await client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
      setOutcome({ kind: "claimed", username: entered });
      return;
    }
    setOutcome({ kind: "editing" });
    setSubmitted(false);
    // Nothing was made, so only what was refused needs typing again.
    setPassword(typed);
    setConfirmation(typed);
    const fieldErrors = serverFieldError(error);
    if (fieldErrors) {
      setServerErrors(fieldErrors);
      focusInvalid();
    } else setFailure(error instanceof Error ? error.message : "Could not create the owner. Try again.");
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

  if (!invite && outcome.kind === "editing" && status.isSuccess && !status.data.setupRequired) {
    return <Navigate to={session.kind === "signedIn" ? "/overview" : "/login"} replace />;
  }
  let body: React.ReactNode;
  if (outcome.kind === "created") {
    body = <Onboarding codes={outcome.codes} currencyFailed={outcome.currencyFailed} />;
  } else if (outcome.kind === "uncertain") {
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
  } else if (outcome.kind === "claimed") {
    body = (
      <div className="flex flex-col gap-4">
        <Alert role="status">
          <AlertTitle>{invite ? "Could not confirm your login." : "This Worthnook already has an owner."}</AlertTitle>
          <AlertDescription>If you just set it up, log in as {outcome.username}.</AlertDescription>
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
    body = <ErrorState title="Could not load Worthnook." message={status.error.message} onRetry={() => void status.refetch()} />;
  } else {
    body = (
      <form ref={form} onSubmit={(event) => void submit(event)} noValidate>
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
          {!invite && status.data?.currencyLocked === false && <Field>
            <FieldLabel htmlFor="setup-currency">Currency</FieldLabel>
            <CurrencySelect id="setup-currency" className="w-full" value={currency || status.data.currencyCode} disabled={sending}
              onChange={(e) => setCurrency(e.target.value)} aria-describedby="setup-currency-help" />
            <FieldDescription id="setup-currency-help">You can’t change this after you add an account.</FieldDescription>
          </Field>}
          {failure ? <FieldError role="alert">{failure}</FieldError> : null}
          <Button type="submit" disabled={sending}>{sending ? "Creating your login…" : "Create login"}</Button>
        </FieldGroup>
      </form>
    );
  }

  return (
    <main id="main-content" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-16">
      <Card variant="surface">
        <CardHeader>
          <CardTitle>
            <h1 className="display-title text-3xl">{outcome.kind === "created" ? "Your login is ready" : title}</h1>
          </CardTitle>
          {outcome.kind !== "created" && <CardDescription className="wrap-anywhere">{invite
            ? `${invite.invitedBy} invited you to a shared household budget. Everyone in it sees and can change all of it, including what you add.${invite.role === "owner" ? " As an owner you can also invite people and change the server’s settings." : ""}`
            : "Create the owner login for this server."}</CardDescription>}
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
    </main>
  );
}
