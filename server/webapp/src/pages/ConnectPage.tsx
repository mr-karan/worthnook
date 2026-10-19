import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useLocation } from "react-router";

import { connectApi, loadPage, signedRequest, type ClientIdentity, type RequestedScope } from "@/api/connections";
import { useDocumentTitle } from "@/components/shell/documentTitle";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/hooks/useSession";
import { SessionPending } from "@/pages/LoginPage";

const SCOPE_TEXT: Record<RequestedScope, { label: string; hint: string }> = {
  read: { label: "Read", hint: "Read your household's accounts, transactions and totals." },
  write: { label: "Write", hint: "Save transactions you dictate." },
  offline_access: { label: "Stay connected", hint: "Keep access after this browser logs out, until you disconnect it in Settings." },
};

function clientLine(client: ClientIdentity): string {
  return client.kind === "metadata_document"
    ? `${client.name}, from ${client.host}.`
    : `${client.name}. The client supplied this name; Worthnook did not check it.`;
}

export function ConnectPage() {
  const location = useLocation();
  const { session } = useSession();
  const oauthQuery = signedRequest(location.search);
  useDocumentTitle("Connect an assistant");

  if (oauthQuery === undefined) {
    return (
      <ConnectCard title="This connection request is not valid">
        <p className="text-sm text-muted-foreground">Start again from your assistant.</p>
      </ConnectCard>
    );
  }
  if (session.kind === "checking") return <SessionPending />;
  if (session.kind === "signedOut") return <Navigate to={`/login?${oauthQuery}`} replace />;
  return <ConsentForm oauthQuery={oauthQuery} userName={session.user.name} />;
}

function ConnectCard({ title, children, footer }: { title: string; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <main id="main-content" className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-16">
      <Card variant="surface">
        <CardHeader>
          <CardTitle><h1 className="font-heading text-xl font-semibold">{title}</h1></CardTitle>
        </CardHeader>
        <CardContent>{children}</CardContent>
        {footer ? <CardFooter className="flex justify-end gap-2 border-t">{footer}</CardFooter> : null}
      </Card>
    </main>
  );
}

function ConsentForm({ oauthQuery, userName }: { oauthQuery: string; userName: string }) {
  const request = useQuery({
    queryKey: ["oauth-connect", oauthQuery],
    queryFn: () => connectApi.describe(oauthQuery),
    retry: false,
    staleTime: Infinity,
  });
  const [unchecked, setUnchecked] = useState<ReadonlySet<RequestedScope>>(new Set());
  const [pending, setPending] = useState<"connect" | "cancel" | null>(null);
  const [error, setError] = useState("");

  if (request.isPending) {
    return (
      <ConnectCard title="Connect an assistant">
        <div role="status" aria-label="Loading the request" className="flex flex-col gap-3">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </ConnectCard>
    );
  }
  if (request.isError) {
    return (
      <ConnectCard title="This connection request is not valid">
        <ErrorState title="Could not read the request." message={request.error.message} />
      </ConnectCard>
    );
  }

  const { client, callbackHost, requested } = request.data;
  const chosen = requested.filter((scope) => !unchecked.has(scope));
  const canConnect = chosen.some((scope) => scope !== "offline_access");

  function toggle(scope: RequestedScope, checked: boolean) {
    setUnchecked((current) => {
      const next = new Set(current);
      if (checked) next.delete(scope);
      else next.add(scope);
      return next;
    });
  }

  async function decide(kind: "connect" | "cancel") {
    setError("");
    setPending(kind);
    try {
      loadPage(kind === "connect" ? await connectApi.connect(oauthQuery, chosen) : await connectApi.cancel(oauthQuery));
    } catch (err) {
      setPending(null);
      setError(err instanceof Error ? err.message : "Could not send your choice. Try again.");
    }
  }

  return (
    <ConnectCard
      title={`Connect ${client.name} to Worthnook?`}
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending !== null} onClick={() => void decide("cancel")}>
            {pending === "cancel" ? "Cancelling…" : "Cancel"}
          </Button>
          <Button type="button" disabled={pending !== null || !canConnect} onClick={() => void decide("connect")}>
            {pending === "connect" ? "Connecting…" : "Connect"}
          </Button>
        </>
      )}
    >
      <CardDescription className="mb-4 flex flex-col gap-1">
        <span>{clientLine(client)}</span>
        <span>It acts as {userName}. After you decide, your browser returns to {callbackHost}.</span>
      </CardDescription>
      <FieldSet>
        <FieldGroup data-slot="checkbox-group">
          {requested.map((scope) => (
            <Field orientation="horizontal" key={scope}>
              <Checkbox id={`connect-scope-${scope}`} checked={!unchecked.has(scope)} onCheckedChange={(checked) => toggle(scope, checked)} />
              <FieldContent>
                <FieldLabel htmlFor={`connect-scope-${scope}`}>{SCOPE_TEXT[scope].label}</FieldLabel>
                <FieldDescription>{SCOPE_TEXT[scope].hint}</FieldDescription>
              </FieldContent>
            </Field>
          ))}
        </FieldGroup>
      </FieldSet>
      {!canConnect ? <FieldError className="mt-3">Choose Read, Write or both.</FieldError> : null}
      {error ? <FieldError role="alert" className="mt-3">{error}</FieldError> : null}
    </ConnectCard>
  );
}
