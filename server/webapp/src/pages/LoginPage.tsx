import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";

import { supportsPasskeys } from "@/api/passkeys";
import { SavedCopy } from "@/components/shell/Offline";
import { useDocumentTitle } from "@/components/shell/documentTitle";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/hooks/useSession";
import { ApiError } from "@/lib/api";
import { useFirstInvalid } from "@/lib/keepFocus";
import { MAX_PASSWORD_LENGTH, MAX_USERNAME_LENGTH } from "@/lib/loginFields";

function returnPath(state: unknown): string {
  if (typeof state !== "object" || state === null || !("from" in state)) return "/overview";
  const from = state.from;
  return typeof from === "string" && from.startsWith("/") && from !== "/login" ? from : "/overview";
}

function suggestedUsername(state: unknown): string | undefined {
  if (typeof state !== "object" || state === null || !("username" in state)) return undefined;
  return typeof state.username === "string" ? state.username : undefined;
}

/** The server gave no answer, or the proxy in front of it did. */
const unreachable = (error: unknown) => error instanceof ApiError && (error.status === 0 || (error.status >= 502 && error.details === null));

function sessionExpired(state: unknown): boolean {
  return typeof state === "object" && state !== null && "expired" in state && state.expired === true;
}

const CANNOT_CONNECT = "Can’t reach Worthnook. Check your connection, then try again.";

export function LoginPage() {
  const { session, status, logIn, logInWithPasskey, recover } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [enteredUsername, setUsername] = useState<string>();
  const [enteredPassword, setPassword] = useState<string>();
  const [recovery, setRecovery] = useState(false);
  const demo = status.data?.demo;
  const username = demo?.username ?? enteredUsername ?? suggestedUsername(location.state) ?? "";
  const password = demo?.password ?? enteredPassword ?? "";
  /** What to correct in the fields. */
  const [error, setError] = useState("");
  /** What went wrong elsewhere, such as a wrong address or no connection. */
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  const { form, focusInvalid } = useFirstInvalid();
  const title = unreachable(status.error) ? "Can’t reach Worthnook" : demo ? "Try Worthnook" : "Log in";
  useDocumentTitle(title);

  const destination = recovery ? "/settings#security" : returnPath(location.state);
  const passkey = !demo && !recovery && !!status.data?.hasPasskeys && supportsPasskeys();
  if (session.kind === "signedIn" && status.data?.authenticated !== false) return <Navigate to={destination} replace />;

  async function signInWithPasskey() {
    setPending(true);
    setError("");
    setProblem("");
    try {
      await logInWithPasskey();
      navigate(destination, { replace: true });
    } catch (err) {
      setProblem(unreachable(err) ? CANNOT_CONNECT : err instanceof ApiError ? err.message : "Your passkey was not used. Try again, or use your password.");
    } finally {
      setPending(false);
    }
  }

  const refuse = (message: string) => {
    setError(message);
    focusInvalid();
  };
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setProblem("");
    if (!username.trim() || !password) {
      refuse(recovery ? "Enter your username and recovery code." : "Enter your username and password.");
      return;
    }
    if (username.trim().length > MAX_USERNAME_LENGTH) {
      refuse(`A username has at most ${MAX_USERNAME_LENGTH} characters.`);
      return;
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      refuse(`A password has at most ${MAX_PASSWORD_LENGTH} characters.`);
      return;
    }
    setPending(true);
    try {
      if (recovery) await recover(username.trim(), password.trim());
      else await logIn(username.trim(), password);
      navigate(destination, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        // A recovery code is shown, so the mistake in it can be found.
        if (!recovery) setPassword("");
        refuse(err.message);
      } else {
        setProblem(unreachable(err) ? CANNOT_CONNECT : err instanceof Error ? err.message : "Could not log in. Try again.");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <main id="main-content" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-10">
      <Card variant="surface" size="lg">
        <CardHeader>
          <CardTitle>
            <h1 className="display-title text-3xl">{title}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {sessionExpired(location.state) ? (
            <Alert className="mb-4" role="status">
              <AlertTitle>Your session ended. Log in again.</AlertTitle>
              <AlertDescription>Unsaved changes were not kept.</AlertDescription>
            </Alert>
          ) : null}
          {status.isPending ? (
            <div aria-label="Loading" className="flex flex-col gap-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : status.isError ? (
            <div className="flex flex-col gap-4">
              <ErrorState
                title={unreachable(status.error) ? "The server did not answer." : "Could not load Worthnook."}
                message={unreachable(status.error) ? "Check your connection, and that the server is running." : status.error.message}
                onRetry={() => void status.refetch()}
              />
              <SavedCopy />
            </div>
          ) : status.data.setupRequired ? (
            <p className="text-sm text-muted-foreground">
              This Worthnook has no owner yet.{" "}
              <Link to="/setup" className="font-medium text-primary underline underline-offset-4 hover:text-foreground">Set it up</Link>{" "}
              to create your login.
            </p>
          ) : (
            <form ref={form} onSubmit={submit} noValidate>
              <FieldGroup>
                {problem ? <Alert variant="destructive"><AlertDescription>{problem}</AlertDescription></Alert> : null}
                {passkey ? <>
                  <Button type="button" size="lg" disabled={pending} onClick={signInWithPasskey}>Log in with a passkey</Button>
                  <p className="text-center text-sm text-muted-foreground">Or use your password</p>
                </> : null}
                {demo ? <p className="text-muted-foreground">Explore a sample budget. Try a purchase or plan the next payday.</p> : <>
                  <Field>
                    <FieldLabel htmlFor="login-username">Username</FieldLabel>
                    <Input
                      id="login-username"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      aria-invalid={error && !username.trim() ? true : undefined}
                      aria-describedby={error && !username.trim() ? "login-error" : undefined}
                    />
                  </Field>
                  <Field data-invalid={error ? true : undefined}>
                    <FieldLabel htmlFor="login-password">{recovery ? "Recovery code" : "Password"}</FieldLabel>
                    <Input
                      id="login-password"
                      type={recovery ? "text" : "password"}
                      autoComplete={recovery ? "one-time-code" : "current-password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={[recovery ? "login-code-help" : "", error ? "login-error" : ""].filter(Boolean).join(" ") || undefined}
                      {...(recovery ? { autoCapitalize: "characters", spellCheck: false } : {})}
                    />
                    {recovery ? <FieldDescription id="login-code-help">You can leave out the dashes.</FieldDescription> : null}
                  </Field>
                </>}
                {error ? <FieldError role="alert" id="login-error">{error}</FieldError> : null}
                <Button type="submit" variant={passkey ? "outline" : "default"} disabled={pending} size="lg">
                  {pending ? "Logging in…" : demo ? "Open the demo" : recovery ? "Log in with recovery code" : "Log in"}
                </Button>
                {demo ? <p className="text-center text-sm text-muted-foreground">Shared demo. Don’t enter personal details. It resets nightly.</p> :
                  <div className="flex flex-col items-center gap-1"><Button type="button" variant="link" disabled={pending} onClick={() => {
                    setRecovery(!recovery);
                    setPassword("");
                    setError("");
                    setProblem("");
                  }}>{recovery ? "Use a password" : "Forgot your password? Use a recovery code"}</Button>
                    <p className="text-center text-sm text-muted-foreground">No recovery code? Ask the household owner for a reset link.</p></div>}
              </FieldGroup>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

export const LOADING_TEXT = "Loading Worthnook…";

export function SessionPending() {
  return (
    <div aria-label="Loading" aria-busy="true" className="flex min-h-svh flex-col gap-4 p-6">
      <p role="status" className="text-sm text-muted-foreground">{LOADING_TEXT}</p>
      <SavedCopy after={3000} />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}
