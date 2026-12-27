import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";

import { supportsPasskeys } from "@/api/passkeys";
import { SavedCopy } from "@/components/shell/Offline";
import { useDocumentTitle } from "@/components/shell/documentTitle";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/hooks/useSession";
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

function sessionExpired(state: unknown): boolean {
  return typeof state === "object" && state !== null && "expired" in state && state.expired === true;
}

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
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useDocumentTitle("Log in");

  const destination = recovery ? "/settings#security" : returnPath(location.state);
  const passkey = !demo && !recovery && supportsPasskeys();
  if (session.kind === "signedIn" && status.data?.authenticated !== false) return <Navigate to={destination} replace />;

  async function signInWithPasskey() {
    setPending(true);
    setError("");
    try {
      await logInWithPasskey();
      navigate(destination, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Try your passkey again or use your password.");
    } finally {
      setPending(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (!username.trim() || !password) {
      setError(recovery ? "Enter your username and recovery code." : "Enter your username and password.");
      return;
    }
    if (username.trim().length > MAX_USERNAME_LENGTH) {
      setError(`A username has at most ${MAX_USERNAME_LENGTH} characters.`);
      return;
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      setError(`A password has at most ${MAX_PASSWORD_LENGTH} characters.`);
      return;
    }
    setPending(true);
    try {
      if (recovery) await recover(username.trim(), password.trim());
      else await logIn(username.trim(), password);
      navigate(destination, { replace: true });
    } catch (err) {
      setPassword("");
      setError(err instanceof Error ? err.message : "Could not log in. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main id="main-content" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-10">
      <Card variant="surface" className="p-1 py-6 sm:p-2 sm:py-8">
        <CardHeader>
          <CardTitle>
            <h1 className="display-title text-3xl">{demo ? "Try Worthnook" : "Log in"}</h1>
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
                title="Could not reach the server."
                message={status.error.message}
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
            <form onSubmit={submit} noValidate>
              <FieldGroup>
                {passkey ? <>
                  <Button type="button" size="lg" disabled={pending} onClick={signInWithPasskey}>Sign in with Passkey</Button>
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
                    />
                  </Field>
                  <Field data-invalid={error ? true : undefined}>
                    <FieldLabel htmlFor="login-password">{recovery ? "Recovery code" : "Password"}</FieldLabel>
                    <Input
                      id="login-password"
                      type="password"
                      autoComplete={recovery ? "one-time-code" : "current-password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? "login-error" : undefined}
                    />
                  </Field>
                </>}
                {error ? <FieldError role="alert" id="login-error">{error}</FieldError> : null}
                <Button type="submit" variant={passkey ? "outline" : "default"} disabled={pending} size="lg">
                  {pending ? "Logging in…" : demo ? "Open the demo" : recovery ? "Sign in with recovery code" : "Log in"}
                </Button>
                {demo ? <p className="text-center text-sm text-muted-foreground">Shared demo. Don’t enter personal details. It resets nightly.</p> :
                  <Button type="button" variant="link" disabled={pending} onClick={() => {
                    setRecovery(!recovery);
                    setPassword("");
                    setError("");
                  }}>{recovery ? "Use a password" : "Use a recovery code"}</Button>}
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
