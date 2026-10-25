import { useState } from "react";

import { useUpdateTransaction } from "@/api/transactions";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { fmtOther, formatMajorUnitsAt, parseMajorUnitsAt } from "@/lib/money";
import type { Transaction } from "@/lib/types";

/** An annotation never added to any total, so a reconciled row keeps it editable. */
export function OriginalPrice({ transaction, onSaved }: { transaction: Transaction; onSaved?: (next: Transaction) => void }) {
  const update = useUpdateTransaction();
  const [editing, setEditing] = useState(false);
  const [code, setCode] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const hasOriginal = typeof transaction.originalAmountCents === "number" && Boolean(transaction.originalCurrency);

  const save = async () => {
    setError(null);
    const upper = code.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(upper)) {
      setError("Enter a three-letter currency code such as JPY.");
      return;
    }
    try {
      // The server owns each currency's scale, so parse a currency the ledger has not met the way the server will freeze it.
      const scale = await api.get<{ code: string; minorDigits: number }>(`/api/v1/currencies/${upper}`);
      const cents = parseMajorUnitsAt(amount, scale.minorDigits);
      if (cents === null) {
        setError(`Enter a positive amount with at most ${scale.minorDigits} decimal places.`);
        return;
      }
      const result = await update.mutateAsync({ id: transaction.id, patch: { originalAmountCents: cents, originalCurrency: scale.code } });
      onSaved?.(result.transaction);
      setEditing(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The price was not saved.");
    }
  };

  const remove = async () => {
    setError(null);
    try {
      const result = await update.mutateAsync({ id: transaction.id, patch: { originalAmountCents: null, originalCurrency: null } });
      onSaved?.(result.transaction);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The price was not removed.");
    }
  };

  const startEditing = () => {
    setCode(transaction.originalCurrency ?? "");
    setAmount(typeof transaction.originalAmountCents === "number" && transaction.originalCurrency
      ? formatMajorUnitsAt(transaction.originalAmountCents, transaction.originalCurrency) : "");
    setError(null);
    setEditing(true);
  };

  // A row with no price abroad asks one quiet question instead of showing an empty field.
  if (!hasOriginal && !editing) {
    return (
      <p data-slot="original-price" className="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
        Paid in another currency?
        <Button type="button" size="xs" variant="link" className="px-1" onClick={startEditing}>Add price</Button>
      </p>
    );
  }
  return (
    <Field data-slot="original-price">
      <FieldLabel>Price abroad</FieldLabel>
      {editing ? (
        <div
          className="flex flex-wrap items-end gap-2"
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void save();
          }}
        >
          <Input aria-label="Currency code" className="w-20 uppercase" maxLength={3} placeholder="JPY" value={code}
            onChange={(event) => setCode(event.target.value)} disabled={update.isPending} />
          <Input aria-label="Amount shown abroad" className="w-36" inputMode="decimal" placeholder="3500" value={amount}
            onChange={(event) => setAmount(event.target.value)} disabled={update.isPending} />
          <Button type="button" size="sm" onClick={() => void save()} disabled={update.isPending}>
            {update.isPending ? "Saving…" : "Save price"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={update.isPending}>Cancel</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {hasOriginal ? (
            <span className="font-medium tabular-nums">
              {fmtOther(transaction.originalAmountCents ?? 0, transaction.originalCurrency ?? "")} {transaction.originalCurrency}
            </span>
          ) : <span className="text-muted-foreground">None</span>}
          <Button type="button" size="xs" variant="outline" onClick={startEditing}>{hasOriginal ? "Edit" : "Add price"}</Button>
          {hasOriginal ? <Button type="button" size="xs" variant="ghost" onClick={() => void remove()} disabled={update.isPending}>Remove</Button> : null}
        </div>
      )}
      <FieldDescription>What the merchant showed. The amount above stays what the bank billed.</FieldDescription>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </Field>
  );
}
