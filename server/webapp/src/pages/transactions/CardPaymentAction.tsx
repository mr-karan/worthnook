import { useState } from "react";
import { useQueries } from "@tanstack/react-query";

import { transactionQuery, useConvertToTransfer, type CardPaymentHint } from "@/api/transactions";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ApiError } from "@/lib/api";
import { fmtCentsSigned } from "@/lib/money";
import type { Account, Transaction } from "@/lib/types";
import { formatRegisterDate } from "./filters";

function candidateIds(error: unknown): string[] | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const candidates = error.details?.candidates;
  return Array.isArray(candidates) && candidates.length > 0 && candidates.every((id) => typeof id === "string") ? candidates : null;
}

/** A row that reads like a card payment can become one leg of a transfer.
 *  When several rows could be the other leg, the person picks one. */
export function CardPaymentAction({ transaction, hint, accounts, onConverted }: {
  transaction: Transaction;
  hint: CardPaymentHint;
  accounts: Account[];
  onConverted: (transaction: Transaction) => void;
}) {
  const convert = useConvertToTransfer();
  const otherAccounts = accounts.filter((account) => !account.archived && account.id !== transaction.accountId);
  const [counterpartAccountId, setCounterpartAccountId] = useState(
    hint.suggestedCounterpartAccountId ?? otherAccounts.find((account) => account.kind === "credit_card")?.id ?? otherAccounts[0]?.id ?? "",
  );
  const candidates = candidateIds(convert.error);
  const candidateRows = useQueries({
    queries: (candidates ?? []).map((id) => ({ ...transactionQuery(id), retry: false })),
  });
  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? "Unknown account";

  const run = (counterpartTransactionId?: string) => {
    if (convert.isPending || !counterpartAccountId) return;
    convert.mutate(
      { id: transaction.id, counterpartAccountId, ...(counterpartTransactionId ? { counterpartTransactionId } : {}) },
      { onSuccess: (result) => onConverted(result.transaction) },
    );
  };

  return (
    <section aria-label="Card payment" data-slot="txn-card-payment" className="flex flex-col gap-2 text-sm">
      <p className="text-muted-foreground">This looks like a card payment. A card payment is a transfer, not spending or income.</p>
      {candidates ? (
        <div className="flex flex-col gap-2">
          <p>More than one transaction on {accountName(counterpartAccountId)} can be the other side. Choose one.</p>
          <ul className="flex flex-col gap-1">
            {candidates.map((id, index) => {
              const row = candidateRows[index]?.data?.transaction;
              return (
                <li key={id}>
                  <Button type="button" variant="outline" size="sm" className="w-full justify-between" disabled={convert.isPending || !row}
                    onClick={() => run(id)}>
                    <span className="truncate">
                      {row ? `${formatRegisterDate(row.date, { day: "numeric", month: "short" })} · ${row.payeeName || "No payee"}` : "Loading…"}
                    </span>
                    {row ? <span className="tabular-nums">{fmtCentsSigned(row.amountCents)}</span> : null}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {hint.suggestedCounterpartAccountId ? null : (
            <NativeSelect aria-label="Other account" value={counterpartAccountId}
              onChange={(event) => setCounterpartAccountId(event.target.value)} disabled={convert.isPending}>
              {otherAccounts.map((account) => <NativeSelectOption key={account.id} value={account.id}>{account.name}</NativeSelectOption>)}
            </NativeSelect>
          )}
          <Button type="button" variant="outline" size="sm" disabled={convert.isPending || !counterpartAccountId} onClick={() => run()}>
            {convert.isPending ? "Saving…" : "This is a card payment"}
          </Button>
          {hint.suggestedCounterpartAccountId ? <span className="text-muted-foreground">With {accountName(counterpartAccountId)}</span> : null}
        </div>
      )}
      {convert.error && !candidates ? (
        <p role="alert" className="text-destructive">{convert.error instanceof Error ? convert.error.message : "Could not save. Try again."}</p>
      ) : null}
    </section>
  );
}
