import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { ArrowLeft, Check, FileUp, LoaderCircle } from "lucide-react";
import { Link, useSearchParams } from "react-router";

import { useAccounts } from "@/api/accounts";
import { useUsers } from "@/api/users";
import {
  isReadRow,
  type ReadStatementRow,
  type StatementUpload,
  useConfirmStatement,
  useUploadStatement,
} from "@/api/statements";
import { PageHeader } from "@/components/PageHeader";
import { isTrackingKind } from "@/components/shell/nav";
import { Panel } from "@/components/Panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

import { BookingFailed, StatementSummary } from "./import/StatementSummary";

const STEPS = ["Reading the file", "Finding transactions", "Matching against Worthnook"] as const;
// The server does all three steps in one request; the timer only shows progress.
const STEP_MS = 900;

type Phase =
  | { step: "choose"; error: string | null }
  | { step: "password"; file: File; error: string | null }
  | { step: "reading"; file: File }
  | { step: "failed"; upload: StatementUpload; message: string }
  | { step: "done"; upload: StatementUpload; added: ReadonlySet<string> };

/** Verified rows missing from the ledger book at once; the rest wait for a person. */
function autoLineIds(rows: ReadStatementRow[]): string[] {
  return rows.filter((row) => row.verified && (row.status === "new" || row.status === "card_payment")).map((row) => row.line.lineId);
}

function ReadingSteps({ fileName }: { fileName: string }) {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setActive((step) => Math.min(step + 1, STEPS.length - 1)), STEP_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <Panel title={fileName} aria-busy="true">
      <div className="grid gap-4">
        <Progress value={((active + 1) / (STEPS.length + 1)) * 100} aria-label="Reading the statement" />
        <ol className="grid gap-2 text-sm">
          {STEPS.map((label, index) => (
            <li key={label} className={cn("flex items-center gap-2", index > active && "text-muted-foreground")}>
              {index < active ? <Check className="size-4 text-positive" aria-hidden="true" />
                : index === active ? <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
                  : <span className="size-4" aria-hidden="true" />}
              {label}
              {index < active ? <span className="sr-only">, done</span> : null}
            </li>
          ))}
        </ol>
      </div>
    </Panel>
  );
}

function DropZone({ disabled, onFile }: { disabled: boolean; onFile: (file: File) => void }) {
  const inputId = useId();
  const [over, setOver] = useState(false);
  const drop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files[0];
    if (file && !disabled) onFile(file);
  };
  return (
    <label htmlFor={inputId}
      onDragOver={(event) => { event.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-control-border bg-card px-6 py-14 text-center transition-colors hover:bg-muted/50 has-[:focus-visible]:border-ring",
        over && "border-primary bg-primary/5",
        disabled && "pointer-events-none opacity-50",
      )}>
      <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
        <FileUp className="size-6" aria-hidden="true" />
      </span>
      <span className="text-base font-medium">Drop a statement here, or choose a file</span>
      <span className="text-sm text-muted-foreground">PDF, CSV or XLSX, up to 10 MB.</span>
      <span className="max-w-md text-sm text-muted-foreground">
        To find the rows, the server sends the file text to its AI provider. For a scanned PDF, it sends images of the pages. The server does not keep the file.
      </span>
      <input id={inputId} type="file" accept=".pdf,.csv,.xlsx,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="sr-only" disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onFile(file);
        }} />
    </label>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The server could not read the statement.";
}

export function ImportPage() {
  const [params, setParams] = useSearchParams();
  const accountsQ = useAccounts();
  // The same AI switch the Assistant and Log read. The server reads every statement with the model.
  const users = useUsers();
  const aiOff = users.isSuccess && !users.aiEnabled;
  const upload = useUploadStatement();
  const confirm = useConfirmStatement();
  const [phase, setPhase] = useState<Phase>({ step: "choose", error: null });
  const [addError, setAddError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const passwordId = useId();
  const accountSelectId = useId();
  const reading = useRef(0);

  const accounts = useMemo(() => (accountsQ.data ?? []).filter((account) => !account.archived && !isTrackingKind(account.kind)), [accountsQ.data]);
  const requested = params.get("account");
  const accountId = accounts.some((account) => account.id === requested) ? requested! : accounts[0]?.id ?? "";
  const account = accounts.find((item) => item.id === accountId);

  /** Sends every read line back, so the server rebuilds the match, and books only `lineIds`. */
  const book = (result: StatementUpload, lineIds: string[], added: ReadonlySet<string>, attempt: number, initial: boolean) => {
    const rows = result.rows.filter(isReadRow);
    const chosen = new Set(lineIds);
    confirm.mutate({
      accountId: result.accountId,
      // A new row books the category the server read for it.
      lines: rows.map(({ line, status, categoryId }) =>
        chosen.has(line.lineId) && status === "new" ? { ...line, categoryId } : line),
      selectedMissingLineIds: lineIds,
    }, {
      onSuccess: (confirmed) => {
        if (attempt !== reading.current) return;
        setAddError(null);
        setPhase({ step: "done", upload: result, added: new Set([...added, ...confirmed.createdRows.map((row) => row.lineId)]) });
      },
      onError: (error) => {
        if (attempt !== reading.current) return;
        if (initial) setPhase({ step: "failed", upload: result, message: errorText(error) });
        else setAddError(errorText(error));
      },
    });
  };

  const bookAutomatic = (result: StatementUpload, attempt: number) => {
    const lineIds = autoLineIds(result.rows.filter(isReadRow));
    if (lineIds.length === 0) setPhase({ step: "done", upload: result, added: new Set() });
    else book(result, lineIds, new Set(), attempt, true);
  };

  const read = (file: File, filePassword?: string) => {
    const attempt = ++reading.current;
    setPhase({ step: "reading", file });
    setAddError(null);
    upload.mutate({ accountId, file, password: filePassword }, {
      onSuccess: (result) => {
        if (attempt !== reading.current) return;
        setPassword("");
        bookAutomatic(result, attempt);
      },
      onError: (error) => {
        if (attempt !== reading.current) return;
        setPassword("");
        const code = error instanceof ApiError ? error.details?.code : undefined;
        if (code === "password_required" || code === "password_incorrect") {
          setPhase({ step: "password", file, error: code === "password_incorrect" ? error.message : null });
        } else {
          setPhase({ step: "choose", error: errorText(error) });
        }
      },
    });
  };

  const startOver = () => {
    reading.current++;
    setPassword("");
    setAddError(null);
    setPhase({ step: "choose", error: null });
  };

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    if (phase.step === "password" && password !== "") read(phase.file, password);
  };

  return (
    <>
      <PageHeader title="Upload statement" actions={
        <Link to="/accounts" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <ArrowLeft data-icon="inline-start" aria-hidden="true" />Accounts
        </Link>
      } />
      <div className="grid w-full min-w-0 gap-4">
        {phase.step === "choose" || phase.step === "password" || phase.step === "reading" ? (
          <FieldGroup className="max-w-sm">
            <Field>
              <FieldLabel htmlFor={accountSelectId}>Account</FieldLabel>
              <NativeSelect id={accountSelectId} className="w-full" value={accountId}
                disabled={phase.step !== "choose" || accounts.length === 0}
                onChange={(event) => setParams((next) => { next.set("account", event.target.value); return next; }, { replace: true })}>
                {accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </NativeSelect>
              <FieldDescription>The transactions go into this account.</FieldDescription>
            </Field>
          </FieldGroup>
        ) : null}

        {phase.step === "choose" ? (
          <>
            {accountsQ.isError ? (
              <Alert variant="destructive"><AlertTitle>The accounts did not load.</AlertTitle>
                <AlertDescription><Button variant="outline" size="sm" onClick={() => void accountsQ.refetch()}>Retry</Button></AlertDescription>
              </Alert>
            ) : accountsQ.isSuccess && accounts.length === 0 ? (
              <Alert><AlertTitle>Add an account first.</AlertTitle>
                <AlertDescription><Link to="/accounts" className="focus-ring underline">Open Accounts</Link></AlertDescription>
              </Alert>
            ) : null}
            {aiOff ? (
              <Alert role="status"><AlertTitle>Upload cannot read files on this server.</AlertTitle>
                <AlertDescription>AI is off, and the server reads each statement with AI. Log transactions by hand, or set up an AI provider on the server.</AlertDescription>
              </Alert>
            ) : null}
            {phase.error ? (
              <Alert variant="destructive" role="alert"><AlertTitle>The statement was not read.</AlertTitle><AlertDescription>{phase.error}</AlertDescription></Alert>
            ) : null}
            <DropZone disabled={!account || aiOff} onFile={(file) => read(file)} />
          </>
        ) : null}

        {phase.step === "password" ? (
          <Panel title={phase.file.name}>
            <form className="grid max-w-sm gap-4" onSubmit={submitPassword}>
              <Field data-invalid={phase.error ? true : undefined}>
                <FieldLabel htmlFor={passwordId}>PDF password</FieldLabel>
                <Input id={passwordId} type="password" autoComplete="off" autoFocus value={password}
                  aria-invalid={phase.error ? true : undefined} onChange={(event) => setPassword(event.target.value)} />
                <FieldDescription>{phase.error ?? "This PDF is protected. The server uses the password for this file only and does not keep it."}</FieldDescription>
              </Field>
              <div className="flex gap-2">
                <Button type="submit" disabled={password === ""}>Open the PDF</Button>
                <Button type="button" variant="secondary" onClick={startOver}>Choose another file</Button>
              </div>
            </form>
          </Panel>
        ) : null}

        {phase.step === "reading" ? <ReadingSteps fileName={phase.file.name} /> : null}

        {phase.step === "failed" ? (
          <BookingFailed message={phase.message} retrying={confirm.isPending}
            onRetry={() => bookAutomatic(phase.upload, reading.current)} onStartOver={startOver} />
        ) : null}

        {phase.step === "done" ? (
          <StatementSummary
            upload={phase.upload}
            rows={phase.upload.rows.filter(isReadRow)}
            added={phase.added}
            accountName={accounts.find((item) => item.id === phase.upload.accountId)?.name ?? "the account"}
            accountId={phase.upload.accountId}
            adding={confirm.isPending}
            addError={addError}
            onAdd={(lineIds) => book(phase.upload, lineIds, phase.added, reading.current, false)}
            onStartOver={startOver}
          />
        ) : null}
      </div>
    </>
  );
}
