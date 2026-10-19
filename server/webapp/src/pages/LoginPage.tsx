import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";

import { connectApi, loadPage, signedRequest } from "@/api/connections";
import { useDocumentTitle } from "@/components/shell/documentTitle";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/hooks/useSession";
import { useAuthStatus } from "@/hooks/useAuthStatus";
import { ApiError, authApi } from "@/lib/api";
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

/** True when the server ended the session, not a plain visit. */
function sessionExpired(state: unknown): boolean {
  return typeof state === "object" && state !== null && "expired" in state && state.expired === true;
}

export function LoginPage() {
  const { session, logIn } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const status = useAuthStatus();
  const [enteredUsername, setUsername] = useState<string>();
  const [enteredPassword, setPassword] = useState<string>();
  const username = enteredUsername ?? suggestedUsername(location.state) ?? status.data?.demo?.username ?? "";
  const password = enteredPassword ?? status.data?.demo?.password ?? "";
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const connect = useSameSiteContinuation(signedRequest(location.search), session.kind);
  useDocumentTitle(connect ? "Log in to connect" : "Log in");

  if (!connect && session.kind === "signedIn") return <Navigate to={returnPath(location.state)} replace />;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (!username.trim() || !password) {
      setError("Enter your username and password.");
      return;
    }
    // Setup refuses these lengths, so no login can hold them; say so instead of the server's validator text.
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
      if (connect?.kind === "form") {
        loadPage(await authApi.loginToConnect(username.trim(), password, connect.oauthQuery));
        return;
      }
      await logIn(username.trim(), password);
      navigate(returnPath(location.state), { replace: true });
    } catch (err) {
      setPassword("");
      setError(err instanceof Error ? err.message : "Could not log in. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main id="main-content" className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-4 py-16">
      <Card variant="surface">
        <CardHeader>
          <CardTitle>
            <h1 className="font-heading text-xl font-semibold">{connect ? "Log in to connect" : "Log in"}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {connect ? (
            <p className="mb-4 text-sm text-muted-foreground">
              {connect.kind === "form" && connect.again
                ? "The assistant asks you to log in again before it connects."
                : "An assistant asks to connect to Worthnook. Log in to see what it asks for."}
            </p>
          ) : null}
          {sessionExpired(location.state) ? (
            <Alert className="mb-4" role="status">
              <AlertTitle>Your session ended. Log in again.</AlertTitle>
              <AlertDescription>Unsaved changes were not kept.</AlertDescription>
            </Alert>
          ) : null}
          {connect?.kind === "resuming" ? (
            <div role="status" aria-label="Continuing" className="flex flex-col gap-3">
              <Skeleton className="h-9 w-full" />
            </div>
          ) : connect?.kind === "failed" ? (
            <ErrorState title="Could not continue the connection." message={connect.message} />
          ) : status.isPending ? (
            <div aria-label="Loading" className="flex flex-col gap-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : status.isError ? (
            <ErrorState
              title="Could not reach the server."
              message={status.error.message}
              onRetry={() => void status.refetch()}
            />
          ) : status.data.setupRequired ? (
            <p className="text-sm text-muted-foreground">
              This Worthnook has no admin yet.{" "}
              <Link to="/setup" className="font-medium text-primary underline underline-offset-4 hover:text-foreground">Set it up</Link>{" "}
              to create your admin account.
            </p>
          ) : !status.data.loginEnabled ? (
            <p className="text-sm text-muted-foreground">
              Login is unavailable. Ask your Worthnook administrator to restore access.{" "}
              <a href="https://worthnook.app/docs/household/#reset-a-password" target="_blank" rel="noreferrer" className="font-medium text-primary underline underline-offset-4 hover:text-foreground">Account recovery</a>
            </p>
          ) : (
            <form onSubmit={submit} noValidate>
              <FieldGroup>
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
                  <FieldLabel htmlFor="login-password">Password</FieldLabel>
                  <Input
                    id="login-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "login-error" : undefined}
                  />
                  {error ? <FieldError id="login-error">{error}</FieldError> : null}
                </Field>
                <Button type="submit" disabled={pending}>
                  {pending ? "Logging in…" : status.data.demo ? "Open the demo" : "Log in"}
                </Button>
                {status.data.demo ? <p className="text-center text-sm text-muted-foreground">Fake data. It resets every night.</p> : null}
                {!status.data.demo ? <p className="text-center text-sm text-muted-foreground">Use your household username and password. Need an account? Ask an admin to add you in Settings → People.</p> : null}
              </FieldGroup>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

type ConnectLogin =
  | { kind: "resuming" }
  | { kind: "form"; oauthQuery: string; again: boolean }
  | { kind: "failed"; message: string };

function useSameSiteContinuation(oauthQuery: string | undefined, sessionKind: "checking" | "signedIn" | "signedOut"): ConnectLogin | undefined {
  const [state, setState] = useState<ConnectLogin | undefined>(oauthQuery === undefined ? undefined : { kind: "resuming" });
  const resumed = useRef(false);
  useEffect(() => {
    if (oauthQuery === undefined || sessionKind === "checking" || resumed.current) return;
    resumed.current = true;
    if (sessionKind === "signedOut") {
      setState({ kind: "form", oauthQuery, again: false });
      return;
    }
    connectApi.resume(oauthQuery).then((next) => {
      const url = new URL(next, window.location.origin);
      const freshLoginRequired = url.origin === window.location.origin && url.pathname.endsWith("/login");
      if (freshLoginRequired) {
        setState({ kind: "form", oauthQuery: url.search.slice(1), again: true });
      } else {
        loadPage(next);
      }
    }, (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) setState({ kind: "form", oauthQuery, again: false });
      else setState({ kind: "failed", message: err instanceof Error ? err.message : "Start again from your assistant." });
    });
  }, [oauthQuery, sessionKind]);
  return state;
}

export const LOADING_TEXT = "Loading Worthnook…";

/** Held while the session check runs, so no page flashes before login. On a slow
 *  link this can last many seconds, so it says in words that the app is loading. */
export function SessionPending() {
  return (
    <div aria-label="Loading" aria-busy="true" className="flex min-h-[calc(100svh-var(--demo-banner-height,0px))] flex-col gap-4 p-6">
      <p role="status" className="text-sm text-muted-foreground">{LOADING_TEXT}</p>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}
