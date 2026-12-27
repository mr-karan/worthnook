import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "react-router";

import { authApi, useAuthStatus } from "@/api/auth";
import { SALARY_DAY_MAX, SALARY_DAY_MIN, useUpdateSettings } from "@/api/settings";
import { CurrencySelect } from "@/components/CurrencySelect";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState } from "@/components/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useSession } from "@/hooks/useSession";
import { api } from "@/lib/api";
import { cn } from "cn";
import { MAX_PASSWORD_LENGTH } from "@/lib/loginFields";
import { formatPeriodRange } from "./overview/periodDates";
import { AgentsPanel } from "./settings/AgentsPanel";
import { AlertsPanel } from "./settings/AlertsPanel";
import { AppearancePanel } from "./settings/AppearancePanel";
import { AppsPanel } from "./settings/AppsPanel";
import { AssistantPanel } from "./settings/AssistantPanel";
import { BackupsPanel } from "./settings/BackupsPanel";
import { HouseholdPanel } from "./settings/HouseholdPanel";
import { NotificationsPanel } from "./settings/NotificationsPanel";
import { OfflinePanel } from "./settings/OfflinePanel";
import { SecurityPanel } from "./settings/SecurityPanel";
import { SettingsField } from "./settings/SettingsField";
import { TagsPanel } from "./settings/TagsPanel";

export function SettingsPage() {
  const { data } = useAuthStatus();
  const user = data?.authenticated === false ? undefined : data?.user;
  const { hash } = useLocation();
  // Everyone is an owner on the demo, so it keeps the server's settings.
  const ownerId = user?.role === "owner" && !data?.demo ? user.id : undefined;
  const showImport = data?.user?.role === "owner" && !data?.demo;
  const sections = [
    { id: "ledger", label: "Ledger", content: <><LedgerPanel />{showImport && <ImportPanel signedIn={data?.authenticated !== false} />}<TagsPanel />{ownerId && <BackupsPanel userId={ownerId} />}</> },
    { id: "appearance", label: "Appearance", content: <AppearancePanel /> },
    ...(ownerId ? [
      { id: "assistant", label: "Assistant", content: <AssistantPanel userId={ownerId} /> },
    ] : []),
    ...(user && !data?.demo ? [{ id: "alerts", label: "Alerts", content: <><NotificationsPanel />{ownerId && <AlertsPanel userId={ownerId} />}</> }] : []),
    ...(user?.role === "owner" ? [
      { id: "agents", label: "Agents", content: <AgentsPanel userId={user.id} /> },
      { id: "apps", label: "Apps", content: <AppsPanel userId={user.id} /> },
    ] : []),
    ...(user ? [{ id: "household", label: "Household", content: <HouseholdPanel user={user} /> }] : []),
    { id: "security", label: "Security", content: <>
      <AccountPanel />
      {user && <SecurityPanel userId={user.id} hasPassword={data?.hasPassword !== false} />}
      {user && !data?.demo && <OfflinePanel userId={user.id} username={user.username} />}
    </> },
  ];
  const current = sections.find(section => "#" + section.id === hash)
    ?? (data?.recoverySession ? sections.at(-1)! : sections[0]!);
  return <>
    <PageHeader title="Settings" />
    <div key={user?.id} className="grid max-w-240 items-start gap-4 @3xl/page:grid-cols-[11rem_minmax(0,1fr)]">
      <nav aria-label="Settings" className={cn("view-strip flex flex-wrap gap-1 @3xl/page:flex-col", sections.length > 5 && "max-sm:grid max-sm:grid-cols-3")}>
        {sections.map(section => <Link key={section.id} to={"#" + section.id}
          aria-current={section === current ? "page" : undefined}
          className="focus-ring flex min-h-(--touch) grow items-center justify-center rounded-lg px-1 text-sm font-semibold text-muted-foreground hover:text-foreground aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-xs @3xl/page:justify-start @3xl/page:px-3">
          {section.label}
        </Link>)}
      </nav>
      <div className="flex min-w-0 flex-col gap-4">
        {data?.authenticated === false && <Link className="text-primary underline" to="/login" state={{ from: "/settings" }}>Sign in to manage access</Link>}
        {data?.authenticated === false && current.id === "security" ? null : current.content}
      </div>
    </div>
  </>;
}

function parseSalaryDay(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const day = Number(trimmed);
  return day >= SALARY_DAY_MIN && day <= SALARY_DAY_MAX ? day : null;
}

interface MonthPreview {
  startDate: string;
  endDate: string;
  next: { startDate: string; endDate: string };
}

/** The server resolves a candidate start day without saving it, so the preview is its own arithmetic. */
function useMonthPreview(startDay: number | null) {
  return useQuery({
    queryKey: ["month-preview", startDay],
    enabled: startDay !== null,
    queryFn: ({ signal }) => api.get<MonthPreview>(`/api/v1/month?startDay=${startDay}`, signal),
  });
}

function LedgerPanel() {
  const status = useAuthStatus();
  const save = useUpdateSettings();
  const [day, setDay] = useState("");
  const [timezone, setTimezone] = useState("");
  const [currency, setCurrency] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    if (!status.data) return;
    setDay(String(status.data.salaryDay));
    setTimezone(status.data.timezone);
    setCurrency(status.data.currencyCode);
  }, [status.data]);

  const salaryDay = parseSalaryDay(day);
  const [previewDay, setPreviewDay] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setPreviewDay(salaryDay), 250);
    return () => clearTimeout(timer);
  }, [salaryDay]);
  const preview = useMonthPreview(previewDay === salaryDay && salaryDay !== status.data?.salaryDay ? salaryDay : null);
  const dayError = submitted && salaryDay === null ? `Enter a whole number from ${SALARY_DAY_MIN} to ${SALARY_DAY_MAX}.` : "";
  const timezoneError = submitted && !timezone.trim() ? "Enter a timezone such as Asia/Kolkata." : "";

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setFailure("");
    if (salaryDay === null || !timezone.trim()) return;
    save.mutate({ salaryDay, timezone: timezone.trim(), ...(status.data?.currencyLocked ? {} : { currencyCode: currency }) }, {
      onSuccess: () => {
        setSubmitted(false);
        toast.add({ title: "Settings saved.", type: "success" });
      },
      onError: (err) => setFailure(err instanceof Error ? err.message : "Could not save the settings. Try again."),
    });
  }

  return (
    <Card aria-labelledby="ledger-heading" className="pb-3">
      <CardHeader>
        <CardTitle><h2 id="ledger-heading">Ledger</h2></CardTitle>
      </CardHeader>
      {status.isPending ? (
        <CardContent><Skeleton role="status" aria-label="Loading settings" className="h-24 w-full" /></CardContent>
      ) : status.isLoadingError ? (
        <CardContent><ErrorState title="Could not load the settings." message={status.error.message} onRetry={() => void status.refetch()} /></CardContent>
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col gap-6">
          <CardContent>
            <FieldGroup>
              <SettingsField id="month-start-day" label="Month starts on" hint="Choose a day from 1 to 28." error={dayError}>
                <Input id="month-start-day" inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)}
                  aria-invalid={!!dayError || undefined} aria-describedby={dayError ? "month-start-day-help month-start-day-error" : "month-start-day-help"} />
                {salaryDay !== null && salaryDay !== status.data.salaryDay ? (
                  previewDay !== salaryDay || preview.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading month dates…</p>
                    : preview.isError ? <div role="alert" className="text-sm">
                      Could not preview month dates. <Button type="button" size="sm" variant="outline" onClick={() => void preview.refetch()}>Retry</Button>
                    </div> : preview.data ? <div role="status" className="flex flex-col gap-1 text-sm text-muted-foreground">
                      <p>This month: {formatPeriodRange(preview.data.startDate, preview.data.endDate)}</p>
                      <p>Next month: {formatPeriodRange(preview.data.next.startDate, preview.data.next.endDate)}</p>
                      <p>Saved assignments keep their months. Their spending and carryover windows move.</p>
                    </div> : null
                ) : null}
              </SettingsField>
              <SettingsField id="timezone" label="Timezone" hint="Use a name such as Asia/Kolkata." error={timezoneError}>
                <Input id="timezone" value={timezone} autoCapitalize="none" spellCheck={false} onChange={(e) => setTimezone(e.target.value)}
                  aria-invalid={!!timezoneError || undefined} />
              </SettingsField>
              {status.data.currencyLocked ? (
                <SettingsField id="currency" label="Currency" staticLabel hint="Locked, because your amounts are in it.">
                  <p id="currency" aria-labelledby="currency-label" className="md:py-2">{status.data.currencyCode}</p>
                </SettingsField>
              ) : (
                <SettingsField id="currency" label="Currency" hint="Locks when you add your first account.">
                  <CurrencySelect id="currency" className="w-full" value={currency || status.data.currencyCode} onChange={(e) => setCurrency(e.target.value)} aria-describedby="currency-help" />
                </SettingsField>
              )}
              {failure ? <FieldError role="alert">{failure}</FieldError> : null}
            </FieldGroup>
          </CardContent>
          <CardFooter className="justify-end border-t [.border-t]:pt-3">
            <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>
          </CardFooter>
        </form>
      )}
    </Card>
  );
}

function ImportPanel({ signedIn }: { signedIn: boolean }) {
  return (
    <Card aria-labelledby="import-heading">
      <CardHeader>
        <CardTitle><h2 id="import-heading">Import</h2></CardTitle>
        <CardDescription>Bring entries in from a CSV file.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        {signedIn ? (
          <Link to="/import" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Import CSV
          </Link>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Sign in as the owner to import a CSV. The server refuses imports while login is turned off.
            </p>
            <Link to="/login" state={{ from: "/import" }} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Sign in
            </Link>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function AccountPanel() {
  const { session, logOut, status } = useSession();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);
  if (session.kind !== "signedIn") return null;
  const { user } = session;

  const logOutNow = async () => {
    setLoggingOut(true);
    try {
      await logOut();
      navigate("/login", { replace: true });
    } catch (err) {
      setLoggingOut(false);
      toast.add({ title: err instanceof Error ? err.message : "Could not log out. Try again.", type: "error" });
    }
  };

  return (
    <Card aria-labelledby="login-heading" className="pb-3">
      <CardHeader>
        <CardTitle><h2 id="login-heading">Your login</h2></CardTitle>
        <CardDescription>{user.name} · {status.data?.user?.role === "member" ? "Member" : "Owner"}</CardDescription>
      </CardHeader>
      <ChangePasswordForm username={user.username} loggingOut={loggingOut} onLogOut={() => void logOutNow()} />
    </Card>
  );
}

function ChangePasswordForm({ username, loggingOut, onLogOut }: { username: string; loggingOut: boolean; onLogOut: () => void }) {
  const status = useAuthStatus();
  const reset = status.data?.recoverySession || status.data?.hasPassword === false;
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(!!status.data?.recoverySession);
  const currentError = !reset && !currentPassword ? "Enter your current password." : "";
  const newError = !newPassword ? "Enter a new password."
    : newPassword.length < 8 || newPassword.length > MAX_PASSWORD_LENGTH ? `Use 8 to ${MAX_PASSWORD_LENGTH} characters.` : "";
  const confirmationError = !confirmation ? "Confirm your new password." : confirmation !== newPassword ? "Passwords do not match." : "";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    setSaved(false);
    setFailure("");
    if (currentError || newError || confirmationError) return;
    setPending(true);
    try {
      await authApi.changePassword(reset ? undefined : currentPassword, newPassword);
      await status.refetch();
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
            {!reset && <SettingsField id="current-password" label="Current password" error={submitted ? currentError : undefined}>
              <Input id="current-password" type="password" autoComplete="current-password" required value={currentPassword}
                aria-invalid={submitted && !!currentError || undefined} onChange={(event) => setCurrentPassword(event.target.value)} disabled={pending} />
            </SettingsField>}
            {status.data?.recoverySession && <p role="status">You used a recovery code. Set a new password within 10 minutes or add a passkey below.</p>}
            <SettingsField id="new-password" label="New password" hint={`Use 8 to ${MAX_PASSWORD_LENGTH} characters. Other browser sessions will end.`} hintId="password-help" error={submitted ? newError : undefined}>
              <Input id="new-password" type="password" autoComplete="new-password" required minLength={8} value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)} aria-invalid={submitted && !!newError || undefined}
                aria-describedby={submitted && newError ? "password-help new-password-error" : "password-help"} disabled={pending} />
            </SettingsField>
            <SettingsField id="confirm-password" label="Confirm new password" error={submitted ? confirmationError : undefined}>
              <Input id="confirm-password" type="password" autoComplete="new-password" required value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)} aria-invalid={submitted && !!confirmationError || undefined} disabled={pending} />
            </SettingsField>
            {failure ? <FieldError role="alert">{failure}</FieldError> : null}
          </> : (
            <SettingsField id="login-password" label="Password" staticLabel>
              <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => { setSaved(false); setOpen(true); }}>{reset ? "Set password" : "Change password"}</Button>
            </SettingsField>
          )}
          {saved ? <p role="status">Password changed. Other browser sessions have ended.</p> : null}
        </FieldGroup>
      </CardContent>
      <CardFooter className="flex-wrap justify-end gap-2 border-t [.border-t]:pt-3">
        <Button type="button" variant="ghost" className={open ? "mr-auto" : undefined} disabled={loggingOut} onClick={onLogOut}>
          {loggingOut ? "Logging out…" : "Log out"}
        </Button>
        {open ? <>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => { setOpen(false); setSubmitted(false); setFailure(""); }}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save password"}</Button>
        </> : null}
      </CardFooter>
    </form>
  );
}
