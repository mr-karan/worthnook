import { useEffect, useRef, useState } from "react";

import { fmtCentsSigned, currencySymbol, parseMajorUnits } from "@/lib/money";
import { useReconcileAccount } from "@/api/accounts";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";

interface Target {
  id: string;
  name: string;
}

/** A zero difference locks cleared rows; a non-zero one offers a single adjustment, then locks. */
export function ReconcileDialog({
  open,
  onOpenChange,
  account,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: Target | null;
}) {
  const [balance, setBalance] = useState("");
  const [comparison, setComparison] = useState<{
    accountId: string;
    targetBalanceCents: number;
    diffCents: number;
    approved: boolean;
  } | null>(null);
  const generation = useRef(0);
  const reconcile = useReconcileAccount();

  useEffect(() => {
    generation.current += 1;
    if (open) {
      setBalance("");
      setComparison(null);
    }
  }, [open, account?.id]);

  if (!account) return null;

  const targetCents = parseMajorUnits(balance, { allowNegative: true, allowZero: true });
  const canCheck = targetCents !== null;
  const currentComparison = comparison?.accountId === account.id && comparison.targetBalanceCents === targetCents ? comparison : null;
  const diff = currentComparison?.diffCents ?? null;

  function check(e: React.FormEvent) {
    e.preventDefault();
    if (!account || targetCents === null || reconcile.isPending) return;
    const requestGeneration = generation.current;
    const submittedAccountId = account.id;
    reconcile.mutate(
      { accountId: account.id, targetBalanceCents: targetCents },
      {
        onSuccess: (r) => {
          if (requestGeneration !== generation.current) return;
          if (r.locked) {
            toast.add({ title: `Reconciled, ${r.reconciledCount} transaction(s) locked`, type: "success" });
            onOpenChange(false);
          } else {
            setComparison({ accountId: submittedAccountId, targetBalanceCents: targetCents, diffCents: r.diffCents, approved: false });
          }
        },
        onError: (err) => { if (requestGeneration === generation.current) toast.add({ title: err instanceof Error ? err.message : "Reconcile failed", type: "error" }); },
      },
    );
  }

  function confirm() {
    if (!currentComparison?.approved || reconcile.isPending) return;
    const requestGeneration = generation.current;
    reconcile.mutate(
      { accountId: currentComparison.accountId, targetBalanceCents: currentComparison.targetBalanceCents, createAdjustment: true },
      {
        onSuccess: (r) => {
          if (requestGeneration !== generation.current) return;
          toast.add({ title: `Reconciled, adjustment added, ${r.reconciledCount + 1} locked`, type: "success" });
          onOpenChange(false);
        },
        onError: (err) => { if (requestGeneration === generation.current) toast.add({ title: err instanceof Error ? err.message : "Reconcile failed", type: "error" }); },
      },
    );
  }

  const pending = reconcile.isPending;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) { generation.current += 1; onOpenChange(next); } }}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Reconcile {account.name}</DialogTitle>
        </DialogHeader>
        <form onSubmit={check}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="recon-balance">Bank balance ({currencySymbol()})</FieldLabel>
              <Input
                id="recon-balance"
                inputMode="decimal"
                value={balance}
                disabled={pending}
                onChange={(e) => {
                  if (pending) return;
                  generation.current += 1;
                  setBalance(e.target.value);
                  setComparison(null);
                }}
                placeholder="What the bank says today"
                className="tabular-nums"
                autoFocus
              />
              <FieldDescription>
                A matching balance locks cleared transactions.
              </FieldDescription>
            </Field>

            {diff !== null && diff !== 0 ? (
              <div className="flex flex-col gap-2 rounded-lg border bg-muted/50 p-3">
                <p className="text-sm">
                  Off by{" "}
                  {/* The sign carries the meaning; the tone only repeats it. */}
                  <span className={cn("tabular-nums", diff < 0 ? "text-destructive" : "text-positive")}>
                    {fmtCentsSigned(diff)}
                  </span>
                  .
                </p>
                <Field orientation="horizontal">
                  <Checkbox
                    id="recon-adjust"
                    checked={currentComparison?.approved ?? false}
                    disabled={pending}
                    onCheckedChange={(approved) => { if (!pending && currentComparison) setComparison({ ...currentComparison, approved }); }}
                  />
                  <FieldLabel htmlFor="recon-adjust" className="font-normal">
                    Add a {fmtCentsSigned(diff)} adjustment
                  </FieldLabel>
                </Field>
              </div>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
                Cancel
              </Button>
              {diff !== null && diff !== 0 ? (
                <Button type="button" onClick={confirm} disabled={pending || !currentComparison?.approved}>
                  {pending ? "Locking…" : "Add adjustment and lock"}
                </Button>
              ) : (
                <Button type="submit" disabled={pending || !canCheck}>
                  {pending ? "Comparing…" : "Compare and lock matches"}
                </Button>
              )}
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
