import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { RecoveryCodes } from "@/components/RecoveryCodes";
import { useDocumentTitle } from "@/components/shell/documentTitle";
import { ErrorState } from "@/components/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import { useFirstInvalid } from "@/lib/keepFocus";
import { confirmationError, PASSWORD_HINT, passwordError } from "@/lib/loginFields";

type Check = { valid: true; name: string; username: string } | { valid: false; message: string };
const PATH = "/api/v1/auth/password-reset";

export function ResetPasswordPage() {
  // After the #, so that it never reaches a server's log.
  const token = useLocation().hash.slice(1);
  return <Reset key={token} token={token} />;
}

function Reset({ token }: { token: string }) {
  const client = useQueryClient();
  const [check, setCheck] = useState<Check>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const [codes, setCodes] = useState<string[]>();
  const { form, focusInvalid } = useFirstInvalid();
  const title = codes ? "Your password is changed" : "Set a new password";
  useDocumentTitle(title);
  useEffect(() => {
    let left = false;
    api.post<Check>(PATH + "/check", { token: token || "none" }).then(result => { if (!left) setCheck(result); }, () => { if (!left) setFailed(true); });
    return () => { left = true; };
  }, [token, attempt]);

  const errors = submitted ? { password: passwordError(password), confirmation: confirmationError(password, confirmation) } : {};
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setFailure("");
    if (passwordError(password) || confirmationError(password, confirmation)) return focusInvalid();
    setPending(true);
    try {
      setCodes((await api.post<{ recoveryCodes: string[] }>(PATH, { token, newPassword: password })).recoveryCodes);
      // This browser may have been logged in as the same person.
      void client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
    } catch (error) {
      if (error instanceof ApiError && error.details?.code === "invalid_reset") setCheck({ valid: false, message: error.message });
      else setFailure(error instanceof Error ? error.message : "Could not save the password. Try again.");
    } finally {
      setPending(false);
    }
  }

  return <main id="main-content" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-16">
    <Card variant="surface">
      <CardHeader>
        <CardTitle><h1 className="display-title text-3xl">{title}</h1></CardTitle>
        {check?.valid && !codes && <CardDescription className="wrap-anywhere">For {check.name}. You’ll be logged out on every device. Your passkeys and old recovery codes stop working.</CardDescription>}
      </CardHeader>
      <CardContent>
        {codes && check?.valid ? <div className="flex flex-col items-start gap-4">
          <p role="status">Log in with your new password. You can add a passkey again in Settings.</p>
          <RecoveryCodes codes={codes} />
          <Link className={buttonVariants()} to="/login" state={{ username: check.username }}>Log in</Link>
        </div> : failed ? <ErrorState title="Could not check the reset link." message="Check your connection."
          onRetry={() => { setFailed(false); setAttempt(attempt + 1); }} />
          : !check ? <p role="status">Checking the reset link…</p>
            : !check.valid ? <div className="flex flex-col items-start gap-4">
              <p role="alert">{check.message}</p>
              <Link className="text-primary underline" to="/login">Log in</Link>
            </div> : <form ref={form} noValidate onSubmit={event => void submit(event)}>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="reset-username">Username</FieldLabel>
                  <Input id="reset-username" autoComplete="username" readOnly value={check.username} />
                </Field>
                <Field data-invalid={errors.password ? true : undefined}>
                  <FieldLabel htmlFor="reset-password">New password</FieldLabel>
                  <Input id="reset-password" type="password" autoComplete="new-password" value={password} disabled={pending}
                    onChange={event => setPassword(event.target.value)} aria-invalid={errors.password ? true : undefined}
                    aria-describedby={errors.password ? "reset-password-help reset-password-error" : "reset-password-help"} />
                  <FieldDescription id="reset-password-help">{PASSWORD_HINT}</FieldDescription>
                  {errors.password ? <FieldError id="reset-password-error">{errors.password}</FieldError> : null}
                </Field>
                <Field data-invalid={errors.confirmation ? true : undefined}>
                  <FieldLabel htmlFor="reset-confirmation">Confirm new password</FieldLabel>
                  <Input id="reset-confirmation" type="password" autoComplete="new-password" value={confirmation} disabled={pending}
                    onChange={event => setConfirmation(event.target.value)} aria-invalid={errors.confirmation ? true : undefined}
                    aria-describedby={errors.confirmation ? "reset-confirmation-error" : undefined} />
                  {errors.confirmation ? <FieldError id="reset-confirmation-error">{errors.confirmation}</FieldError> : null}
                </Field>
                {failure ? <FieldError role="alert">{failure}</FieldError> : null}
                <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save password"}</Button>
              </FieldGroup>
            </form>}
      </CardContent>
    </Card>
  </main>;
}
