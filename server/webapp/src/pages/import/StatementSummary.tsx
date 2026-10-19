import { useState } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { Link } from "react-router";

import { isRefusedRow, type ReadStatementRow, type StatementUpload } from "@/api/statements";
import { Panel } from "@/components/Panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { shortDate } from "@/lib/dates";
import { fmtOther } from "@/lib/money";

function BalanceCheck({ check, currency }: { check: StatementUpload["balanceCheck"]; currency: string }) {
  const money = (cents: number | null) => (cents === null ? "Not shown" : fmtOther(cents, currency));
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
      <span><span className="text-muted-foreground">Opening balance </span><span className="tabular-nums">{money(check.openingBalanceCents)}</span></span>
      <span><span className="text-muted-foreground">Closing balance </span><span className="tabular-nums">{money(check.closingBalanceCents)}</span></span>
      {check.status === "agrees" ? (
        <span className="inline-flex items-center gap-1 text-muted-foreground"><CircleCheck className="size-4" aria-hidden="true" />The transactions add up to the closing balance.</span>
      ) : check.status === "differs" ? (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <TriangleAlert className="size-4" aria-hidden="true" />
          The transactions do not add up to the closing balance. Difference {fmtOther(check.differenceCents, currency)}.
        </span>
      ) : (
        <span className="text-muted-foreground">The statement does not show both balances, so the server cannot check the total.</span>
      )}
    </div>
  );
}

function payeeOf(row: ReadStatementRow): string {
  return row.line.payee ?? row.description;
}

function RowLine({ row, currency }: { row: ReadStatementRow; currency: string }) {
  return (
    <>
      <span className="w-16 shrink-0 tabular-nums text-muted-foreground">{shortDate(row.line.date)}</span>
      <span className="min-w-0 flex-1 truncate" title={row.description}>{payeeOf(row)}</span>
      <span className="shrink-0 tabular-nums">{fmtOther(row.line.amountCents, currency)}</span>
    </>
  );
}

/** The rows the server could not check: a person picks which to add. */
function AddThese({ rows, currency, adding, onAdd }: {
  rows: ReadStatementRow[];
  currency: string;
  adding: boolean;
  onAdd: (lineIds: string[]) => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(rows.map((row) => row.line.lineId)));
  const picked = rows.filter((row) => chosen.has(row.line.lineId)).map((row) => row.line.lineId);
  return (
    <section aria-labelledby="add-these" className="grid gap-2">
      <h3 id="add-these" className="text-sm font-medium">Add these</h3>
      <p className="text-sm text-muted-foreground">
        This PDF has no text layer, so these transactions come from page images. Compare each one with the statement.
      </p>
      <ul className="grid gap-1">
        {rows.map((row) => (
          <li key={row.line.lineId} className="flex items-center gap-3 text-sm">
            <Checkbox aria-label={`Add ${payeeOf(row)}, ${shortDate(row.line.date)}`} checked={chosen.has(row.line.lineId)} disabled={adding}
              onCheckedChange={(on) => setChosen((current) => {
                const next = new Set(current);
                if (on) next.add(row.line.lineId); else next.delete(row.line.lineId);
                return next;
              })} />
            <RowLine row={row} currency={currency} />
          </li>
        ))}
      </ul>
      <div>
        <Button variant="secondary" size="sm" disabled={adding || picked.length === 0} onClick={() => onAdd(picked)}>
          {adding ? "Adding…" : picked.length === 1 ? "Add 1 transaction" : `Add ${picked.length} transactions`}
        </Button>
      </div>
    </section>
  );
}

export function StatementSummary({ upload, rows, added, accountName, accountId, adding, addError, onAdd, onStartOver }: {
  upload: StatementUpload;
  rows: ReadStatementRow[];
  /** Line ids the server booked from this file. */
  added: ReadonlySet<string>;
  accountName: string;
  accountId: string;
  adding: boolean;
  addError: string | null;
  onAdd: (lineIds: string[]) => void;
  onStartOver: () => void;
}) {
  const refused = upload.rows.filter(isRefusedRow);
  const already = rows.filter((row) => row.status === "recorded").length;
  const toAdd = rows.filter((row) => row.bookable && !row.verified && !added.has(row.line.lineId));
  const maybe = rows.filter((row) => row.status === "possible_duplicate" && !added.has(row.line.lineId));
  return (
    <Panel title={`Added ${added.size} · already there ${already}`}>
      <div className="grid gap-5">
        <p className="text-sm text-muted-foreground">
          The transactions are in {accountName}. Change any of them in Activity.
        </p>
        <BalanceCheck check={upload.balanceCheck} currency={upload.currency} />

        {toAdd.length > 0 ? (
          <AddThese key={toAdd.map((row) => row.line.lineId).join()} rows={toAdd} currency={upload.currency} adding={adding} onAdd={onAdd} />
        ) : null}
        {addError ? <p role="alert" className="text-sm text-destructive">{addError}</p> : null}

        {maybe.length > 0 ? (
          <section aria-labelledby="maybe-there" className="grid gap-2">
            <h3 id="maybe-there" className="text-sm font-medium">Maybe already there</h3>
            <p className="text-sm text-muted-foreground">Worthnook may already have each of these. Open the transaction to check, or add it anyway.</p>
            <ul className="grid gap-1">
              {maybe.map((row) => (
                <li key={row.line.lineId} className="flex items-center gap-3 text-sm">
                  <RowLine row={row} currency={upload.currency} />
                  {row.transactionIds[0] ? (
                    <Link className="focus-ring shrink-0 underline" to={`/transactions?range=all&transaction=${encodeURIComponent(row.transactionIds[0])}`}>
                      Open
                    </Link>
                  ) : null}
                  <Button variant="ghost" size="sm" className="shrink-0" disabled={adding} onClick={() => onAdd([row.line.lineId])}
                    aria-label={`Add ${payeeOf(row)}, ${shortDate(row.line.date)} anyway`}>
                    Add anyway
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {refused.length > 0 ? (
          <section aria-labelledby="not-read" className="grid gap-2 text-sm">
            <h3 id="not-read" className="font-medium">{refused.length === 1 ? "1 line was not read" : `${refused.length} lines were not read`}</h3>
            <p className="text-muted-foreground">The server could not find these values in the file. Add them by hand if they are real.</p>
            <ul className="grid gap-1">
              {refused.map((item) => (
                <li key={`${item.source}-${item.reason}`}>
                  <span className="tabular-nums">{upload.source === "images" ? "Page" : "Line"} {item.source}</span>: {item.refusal}
                  {item.description ? <span className="block truncate font-mono text-xs text-muted-foreground" title={item.description}>{item.description}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Link to={`/transactions?accounts=${encodeURIComponent(accountId)}&range=year`} className={buttonVariants()}>Open Activity</Link>
          <Button variant="secondary" onClick={onStartOver} disabled={adding}>Upload another file</Button>
        </div>
      </div>
    </Panel>
  );
}

/** A failed booking keeps the read rows so the person can try again. */
export function BookingFailed({ message, retrying, onRetry, onStartOver }: {
  message: string;
  retrying: boolean;
  onRetry: () => void;
  onStartOver: () => void;
}) {
  return (
    <Alert role="alert">
      <AlertTitle>No transactions were added.</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={onRetry} disabled={retrying}>{retrying ? "Adding…" : "Try again"}</Button>
          <Button size="sm" variant="secondary" onClick={onStartOver} disabled={retrying}>Upload another file</Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
