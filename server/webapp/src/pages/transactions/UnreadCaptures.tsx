import { useEffect, useId, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { useAccounts } from "@/api/accounts";
import { useUnreadCaptures, useConfirmCapture, useDismissCapture, type Capture, type CaptureFields } from "@/api/captures";
import { useCategories, useCategoryGroups } from "@/api/categories";
import { usePayees } from "@/api/payees";
import { useCreateTag, useTags } from "@/api/tags";
import { transactionActivityUrl, useSetTransactionTags } from "@/api/transactions";
import { TransactionFields, type Direction } from "@/components/TransactionFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import { isIsoDate } from "@/lib/dates";
import { formatMajorUnits, parseMajorUnits } from "@/lib/money";
import type { TransactionTag } from "@/lib/types";
import { captureSummary } from "./captureNotice";
import { buildCategoryGroups } from "./filters";
import { householdDate, useHouseholdTimeZone } from "./registerFormat";

const DIRECTIONS: readonly Direction[] = ["out", "in"];

export function UnreadCapturesLine({ enabled }: { enabled: boolean }) {
  const captures = useUnreadCaptures(enabled);
  const categoriesQ = useCategories();
  const [queue, setQueue] = useState<Capture[] | null>(null);
  const list = captures.data?.captures ?? [];
  if (list.length === 0 && queue === null) return null;
  const count = list.length;
  const categoryName = (id: string) => categoriesQ.data?.find((category) => category.id === id)?.name;
  return (
    <>
      {count > 0 ? (
        <p data-slot="unread-captures" className="w-fit rounded-lg bg-warning-soft px-3 py-1.5 text-sm">
          {captureSummary(list, Boolean(captures.data?.nextCursor), categoryName)}
          <span aria-hidden="true"> · </span>
          <Button variant="link" size="sm" className="h-auto p-0 align-baseline font-semibold text-foreground underline" onClick={() => setQueue(list)}>
            {count === 1 ? "Add it" : "Add them"}
          </Button>
        </p>
      ) : null}
      {queue !== null ? <CaptureAddDialog captures={queue} onClose={() => setQueue(null)} /> : null}
    </>
  );
}

function CaptureAddDialog({ captures, onClose }: { captures: Capture[]; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const capture = captures[index];
  const next = () => {
    if (index + 1 < captures.length) setIndex(index + 1);
    else onClose();
  };
  return (
    <Dialog open={capture !== undefined} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[36rem]">
        {capture ? <CaptureForm key={capture.id} capture={capture} position={index + 1} total={captures.length} onDone={next} onCancel={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CaptureForm({ capture, position, total, onDone, onCancel }: {
  capture: Capture;
  position: number;
  total: number;
  onDone: () => void;
  onCancel: () => void;
}) {
  const idPrefix = useId();
  const navigate = useNavigate();
  const accountsQ = useAccounts();
  const categoriesQ = useCategories();
  const groupsQ = useCategoryGroups();
  const payeesQ = usePayees();
  const tagsQ = useTags();
  const confirm = useConfirmCapture();
  const dismiss = useDismissCapture();
  const setTags = useSetTransactionTags();
  const createTag = useCreateTag();
  const draft = capture.draft;
  const activeAccounts = useMemo(() => (accountsQ.data ?? []).filter((account) => !account.archived), [accountsQ.data]);
  const [amount, setAmount] = useState(draft && draft.amountCents > 0 ? formatMajorUnits(draft.amountCents) : "");
  const [direction, setDirection] = useState<Direction>(draft?.isIncome ? "in" : "out");
  const [date, setDate] = useState(draft && isIsoDate(draft.date) ? draft.date : "");
  const [payee, setPayee] = useState(draft?.payee ?? "");
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(draft?.categoryId ?? null);
  const [notes, setNotes] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [createdTags, setCreatedTags] = useState<TransactionTag[]>([]);
  const [error, setError] = useState<string | null>(null);
  const busy = confirm.isPending || dismiss.isPending;

  // A message the server could not read still says when the bank sent it.
  const timeZone = useHouseholdTimeZone();
  useEffect(() => {
    if (date || !timeZone) return;
    setDate(householdDate(capture.receivedAt, timeZone));
  }, [date, timeZone, capture.receivedAt]);

  useEffect(() => {
    if (accountId || !draft?.accountId) return;
    if (activeAccounts.some((account) => account.id === draft.accountId)) setAccountId(draft.accountId);
  }, [accountId, activeAccounts, draft?.accountId]);

  const availableTags = useMemo(() => {
    const byId = new Map<string, TransactionTag>();
    for (const tag of tagsQ.data ?? []) byId.set(tag.id, tag);
    for (const tag of createdTags) byId.set(tag.id, tag);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [tagsQ.data, createdTags]);

  const createTagNamed = async (name: string): Promise<TransactionTag | null> => {
    try {
      const { tag } = await createTag.mutateAsync({ name });
      setCreatedTags((current) => current.some((item) => item.id === tag.id) ? current : [...current, tag]);
      return tag;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not create the tag. Try again.");
      return null;
    }
  };

  const save = () => {
    if (busy) return;
    const magnitude = parseMajorUnits(amount);
    if (magnitude === null) { setError("Enter an amount."); return; }
    if (!accountId) { setError("Choose an account."); return; }
    if (!isIsoDate(date)) { setError("Choose a date."); return; }
    setError(null);
    const fields: CaptureFields = {
      accountId,
      amountCents: direction === "in" ? magnitude : -magnitude,
      date,
      ...(payee.trim() ? { payeeName: payee.trim() } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
    confirm.mutate({ id: capture.id, fields }, {
      onSuccess: ({ transaction }) => {
        toast.add({ title: "Transaction added", type: "success", actionProps: {
          children: "View", onClick: () => navigate(transactionActivityUrl(transaction.id)),
        } });
        if (tagIds.length > 0) {
          setTags.mutate({ id: transaction.id, tagIds }, {
            onError: (failure) => toast.add({ title: failure instanceof Error ? failure.message : "Tags not saved. Add them to the transaction.", type: "error" }),
          });
        }
        onDone();
      },
      onError: (failure) => {
        // A 409 means another entry already holds this message: the server linked them.
        const existing = failure instanceof ApiError && failure.status === 409 ? failure.details?.transactionId : undefined;
        if (typeof existing === "string" && existing.length > 0) {
          toast.add({ title: "This message is already in Activity.", type: "success", actionProps: {
            children: "View", onClick: () => navigate(transactionActivityUrl(existing)),
          } });
          onDone();
          return;
        }
        setError(failure instanceof Error ? failure.message : "Could not add the transaction. Try again.");
      },
    });
  };

  const deleteMessage = () => {
    if (busy) return;
    setError(null);
    dismiss.mutate(capture.id, {
      onSuccess: () => {
        toast.add({ title: "Message deleted.", type: "success" });
        onDone();
      },
      onError: (failure) => setError(failure instanceof Error ? failure.message : "Could not delete the message. Try again."),
    });
  };

  const categories = categoriesQ.data ?? [];
  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <DialogHeader>
        <DialogTitle>Add bank message</DialogTitle>
        <DialogDescription>
          {total > 1 ? `Message ${position} of ${total}. ` : ""}Check the details against the message, then add it.
        </DialogDescription>
      </DialogHeader>
      <figure className="flex flex-col gap-1">
        <figcaption className="text-xs text-muted-foreground">From {capture.sender}</figcaption>
        <blockquote className="border-l-2 pl-3 text-sm whitespace-pre-wrap break-words">{capture.body}</blockquote>
      </figure>
      {capture.parseError ? <p className="text-sm text-muted-foreground">{capture.parseError}</p> : null}
      <TransactionFields
        idPrefix={idPrefix}
        disabled={busy}
        amount={amount}
        onAmountChange={setAmount}
        direction={direction}
        onDirectionChange={setDirection}
        directions={DIRECTIONS}
        date={date}
        onDateChange={setDate}
        shape={{
          kind: "flow",
          payee,
          onPayeeChange: setPayee,
          payeeOptions: (payeesQ.data ?? []).map((item) => item.name),
          categoryId,
          onCategoryChange: setCategoryId,
          categories,
          categoryGroups: buildCategoryGroups(categories, groupsQ.data ?? []),
          remember: null,
          accountId,
          onAccountChange: setAccountId,
          accounts: activeAccounts.map((account) => ({ id: account.id, label: account.name })),
        }}
        notes={notes}
        onNotesChange={setNotes}
        tags={{ available: availableTags, selectedIds: tagIds, onChange: setTagIds, onCreate: createTagNamed, busy: createTag.isPending }}
      />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="ghost" className="sm:mr-auto" disabled={busy} onClick={deleteMessage}>
          {dismiss.isPending ? "Deleting…" : "Delete message"}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy || accountsQ.isLoading}>
          {confirm.isPending ? "Saving…" : direction === "in" ? "Log income" : "Log expense"}
        </Button>
      </DialogFooter>
    </form>
  );
}
