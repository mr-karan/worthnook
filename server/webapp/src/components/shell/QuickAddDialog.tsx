import { useEffect, useMemo, useRef, useState } from "react";

import { useLocation, useNavigate } from "react-router";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { bootstrapQuery, invalidateLedger, useBootstrap } from "@/api/ledger";
import { buildCategoryGroups } from "@/pages/transactions/filters";
import { dateIn, fullDate, isIsoDate } from "@/lib/dates";
import { type EntrySuggestion, usePayeeCategory, usePayeeSuggestions, usePayees } from "@/api/payees";
import { type NewTransaction, useCreateTransaction } from "@/api/transactions";
import { type CategorySource, useParseQuickEntry, type QuickEntryDraft } from "@/api/ai";
import { useAiEnabled } from "@/hooks/useSession";
import { amountPlaceholder, currencyMinorDigits, currencySymbol, fmtCents, fmtExact, formatMajorUnits, majorUnitErrorText, readMajorUnits, type MajorUnitReading } from "@/lib/money";
import { draftTags, tagDraft } from "@/lib/tags";
import { ApiError, formErrors } from "@/lib/api";
import { isReachable, useReachable } from "@/lib/reach";
import { keepExpense, useWaiting } from "@/lib/waiting";
import { useUndo } from "@/undo/UndoProvider";
import { cn } from "cn";
import { detectCardPayment } from "../../../../src/transactions/card_payments/rules";
import { AccountSelect, CategoryLabel, DirectionToggle, PayeeCombobox, ReadOnlyFact, TransactionFields, type Direction } from "@/components/TransactionFields";
import { AmountPreview } from "@/components/AmountPreview";
import { CategoryPicker } from "@/components/CategoryPicker";
import { AccountDialog } from "@/components/accounts/AccountDialog";
import { DateField } from "@/components/DateField";
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTextarea, PromptInputTools } from "@/components/ai-elements/prompt-input";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";

// The server's limits (server/src/limits.ts).
const PAYEE_MAX = 200;
const NOTES_MAX = 2000;
const LINE_MAX = 2000;

const SOURCE_LABEL: Record<CategorySource, string> = { payee_memory: "Payee memory", dictionary: "Dictionary", model: "Model" };

/** Where a draft value came from, so a person knows which ones to check. */
function SourceHint({ source }: { source: CategorySource | null }) {
  if (source === null) return null;
  return <Badge variant={source === "model" ? "secondary" : "soft-in"} data-source={source}>{SOURCE_LABEL[source]}</Badge>;
}

const LAST_ACCOUNT_KEY = "worthnook_last_account";

/** The last-used account if it still exists; none when storage is unavailable. */
function lastAccountId(available: string[]): string | null {
  try {
    const id = window.localStorage.getItem(LAST_ACCOUNT_KEY);
    return id && available.includes(id) ? id : null;
  } catch {
    return null;
  }
}
function rememberAccount(id: string): void {
  try {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, id);
  } catch {
    /* preference is best-effort */
  }
}

/** What the category has left once the write has reached the plan, or null if the plan cannot say. */
async function categoryLeft(client: QueryClient, categoryId: string) {
  const read = () => client.fetchQuery(bootstrapQuery);
  // Another change can cancel the refresh this joins, and starts its own.
  const { budget } = await read().catch(read);
  return budget.groups.flatMap((group) => group.categories).find((category) => category.categoryId === categoryId) ?? null;
}

const DIRECTIONS: readonly Direction[] = ["out", "in", "transfer"];

const LOG_LABEL: Record<Direction, string> = { out: "Log expense", in: "Log income", transfer: "Log transfer" };

const SERVER_FIELD_LABEL: Readonly<Record<string, string>> = {
  amountCents: "Amount", payeeName: "Payee", notes: "Notes", date: "Date", accountId: "Account", transferAccountId: "To",
};

/** One line under what was saved, with where to go next. Undo has the message's own button. */
function ToastNote({ text, action, onAction }: { text?: string; action: string; onAction: () => void }) {
  return <>{text} <Button type="button" variant="link" size="flush" className="justify-start" onClick={onAction}>{action}</Button></>;
}

const DRAFT_DIRECTIONS: readonly Direction[] = ["out", "in"];

type Stage = "line" | "draft" | "form";

/** The amount is typed unsigned and the direction sets its sign, so this shows the figure the ledger will hold. */
export function quickAddGuidance({
  direction,
  amount,
  digits,
  accountName,
  transferAccountName,
  sameAccount,
  refundOf = null,
  payee = "",
  notes = "",
}: {
  direction: Direction;
  amount: MajorUnitReading;
  digits: number;
  accountName: string | null;
  transferAccountName: string | null;
  sameAccount: boolean;
  /** The spending category that makes money in a refund. */
  refundOf?: string | null;
  payee?: string;
  notes?: string;
}): { text: string; tone: "hint" | "error" } {
  if (!amount.ok) {
    if (amount.error === "empty") return { text: "Enter an amount.", tone: "hint" };
    if (amount.error === "negative") return { text: "Use Out or In instead of a minus sign.", tone: "error" };
    return { text: majorUnitErrorText(amount.error, digits), tone: "error" };
  }
  if (!accountName) return { text: "Choose an account.", tone: "hint" };
  if (direction !== "transfer" && payee.trim().length > PAYEE_MAX) {
    return { text: `Payee: use ${PAYEE_MAX} characters or fewer. It has ${payee.trim().length}.`, tone: "error" };
  }
  if (notes.trim().length > NOTES_MAX) {
    return { text: `Notes: use ${NOTES_MAX} characters or fewer. They have ${notes.trim().length}.`, tone: "error" };
  }
  const figure = fmtExact(amount.minor);
  if (direction === "transfer") {
    if (!transferAccountName) return { text: "Choose the destination account.", tone: "hint" };
    if (sameAccount) {
      return { text: "Choose a different destination account.", tone: "error" };
    }
    return {
      text: `Moves ${figure} from ${accountName} to ${transferAccountName}. Transfers are not spending or income.`,
      tone: "hint",
    };
  }
  return {
    text: direction === "out" ? `Takes ${figure} from ${accountName}.`
      : refundOf ? `Adds ${figure} to ${accountName}, as money back in ${refundOf}. It is not income.`
        : `Adds ${figure} to ${accountName}.`,
    tone: "hint",
  };
}

export function QuickAddDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { trackChange } = useUndo();
  const { pathname } = useLocation();
  const launch = useBootstrap();
  // Without the server a new expense can wait on this device, if its person allowed that.
  const reachable = useReachable();
  const mayWait = useWaiting().username !== undefined;
  // Nobody should stand at a counter for an answer that is not coming.
  const create = useCreateTransaction(mayWait ? 6_000 : undefined);
  // Kept figures may be from an earlier day.
  const today = launch.data && mayWait && !reachable ? dateIn(launch.data.settings.timezone) : launch.data?.today;
  const payees = usePayees(open);
  const parse = useParseQuickEntry();
  const aiEnabled = useAiEnabled();
  const [stage, setStage] = useState<Stage>("form");
  const autoStage: Stage = aiEnabled && reachable ? "line" : "form";
  const [openSeen, setOpenSeen] = useState(false);
  const [stageChosen, setStageChosen] = useState(false);
  // Set before the request, so an Enter and a click in the same close animation book one row.
  const logged = useRef(false);
  const attempt = useRef<{ id: string; occurredAt: number } | null>(null);
  if (open !== openSeen) {
    setOpenSeen(open);
    if (open) {
      setStage(autoStage);
      setStageChosen(false);
    }
  }
  const [line, setLine] = useState("");
  const [unreadLine, setUnreadLine] = useState<{ line: string; message: string } | null>(null);
  const draftGeneration = useRef(0);
  const [parsePending, setParsePending] = useState(false);
  const [draft, setDraft] = useState<QuickEntryDraft | null>(null);
  const lineInputRef = useRef<HTMLTextAreaElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);

  const activeAccounts = useMemo(() => launch.data?.accounts ?? [], [launch.data?.accounts]);

  const [amount, setAmount] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [direction, setDirection] = useState<Direction>("out");
  const suggestions = usePayeeSuggestions(open, stage === "form" && direction === "in" ? "in" : "out");
  const [chosenAccountId, setChosenAccountId] = useState("");
  const [transferAccountId, setTransferAccountId] = useState("");
  // undefined until the person or their line names one. Null is a choice too: uncategorised.
  const [chosenCategoryId, setChosenCategoryId] = useState<string | null>();
  const [payee, setPayee] = useState("");
  const [notes, setNotes] = useState("");
  // Pay does not land on a credit card, so only spending starts from the last account whatever its kind.
  const usualAccounts = direction === "out" ? activeAccounts : activeAccounts.filter((account) => account.kind !== "credit_card");
  const accountId = chosenAccountId || (lastAccountId(usualAccounts.map((account) => account.id)) ?? usualAccounts[0]?.id ?? activeAccounts[0]?.id ?? "");
  const incomeGroups = new Set(launch.data?.categoryGroups.filter((group) => group.isIncome).map((group) => group.id));
  const categoryById = (id: string | null | undefined) => launch.data?.categories.find((category) => category.id === id);
  const isIncomeCategory = (id: string | null | undefined) => incomeGroups.has(categoryById(id)?.groupId ?? "");
  const rememberedId = usePayeeCategory(payee, direction === "in" ? "in" : "out",
    open && reachable && direction !== "transfer" && chosenCategoryId === undefined);
  // Left uncategorised, a card payment is saved as a transfer, and the notes can be what says it is one.
  const paysCard = direction === "out" && detectCardPayment({ payeeName: payee, notes, amountCents: -1,
    accountKind: activeAccounts.find((account) => account.id === accountId)?.kind ?? "" })?.confidence === "strong";
  const rememberedCategoryId = paysCard || isIncomeCategory(rememberedId) !== (direction === "in") ? null : categoryById(rememberedId)?.id ?? null;
  const categoryDeleted = Boolean(chosenCategoryId) && launch.data !== undefined && !categoryById(chosenCategoryId);
  const categoryId = categoryDeleted ? null : chosenCategoryId === undefined ? rememberedCategoryId : chosenCategoryId;
  const refundOf = direction === "in" && categoryId !== null && !isIncomeCategory(categoryId) ? categoryById(categoryId)?.name ?? null : null;
  const [date, setDate] = useState("");
  const [dateTouched, setDateTouched] = useState(false);
  const [tags, setTags] = useState(tagDraft);
  const [cleared, setCleared] = useState(true);
  const [serverAmountError, setServerAmountError] = useState<string | null>(null);
  const [serverDateError, setServerDateError] = useState<string | null>(null);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const isTransfer = direction === "transfer";

  useEffect(() => {
    draftGeneration.current += 1;
    setParsePending(false);
    if (!open) return;
    logged.current = false;
    attempt.current = null;
    setLine("");
    setUnreadLine(null);
    setDraft(null);
    setAmount("");
    setAttempted(false);
    setSaveError(null);
    setServerAmountError(null);
    setServerDateError(null);
    setDirection("out");
    setChosenCategoryId(undefined);
    setPayee("");
    setDate(today ?? "");
    setDateTouched(false);
    setNotes("");
    setTags(tagDraft());
    setCleared(true);
    setChosenAccountId("");
    setTransferAccountId("");
  }, [open]);

  useEffect(() => {
    if (open && !dateTouched && today) setDate(today);
  }, [open, dateTouched, today]);

  const amountDigits = currencyMinorDigits();
  const amountReading = readMajorUnits(amount);
  const magnitude = amountReading.ok ? amountReading.minor : null;
  const accountValid = activeAccounts.some((account) => account.id === accountId);
  const destinationValid = transferAccountId !== accountId && activeAccounts.some((account) => account.id === transferAccountId);
  const textValid = (isTransfer || payee.trim().length <= PAYEE_MAX) && notes.trim().length <= NOTES_MAX;
  const valid = magnitude !== null && accountValid && isIsoDate(date) && (!isTransfer || destinationValid) && textValid;
  const accountLabel = (id: string) => activeAccounts.find((a) => a.id === id)?.name ?? null;
  const guidance = quickAddGuidance({
    direction,
    amount: amountReading,
    digits: amountDigits,
    accountName: accountId ? accountLabel(accountId) : null,
    transferAccountName: transferAccountId ? accountLabel(transferAccountId) : null,
    sameAccount: Boolean(transferAccountId) && transferAccountId === accountId,
    refundOf,
    payee,
    notes,
  });
  // Whoever types in today's balance and then logs older purchases counts them twice.
  const countedBefore = isIsoDate(date) ? activeAccounts.find((account) => account.openingBalanceCents !== 0
    && (account.id === accountId || (isTransfer && account.id === transferAccountId))
    && date < dateIn(launch.data!.settings.timezone, new Date(account.createdAt))) : undefined;
  const amountError = magnitude === null && (amount.trim() !== "" || attempted) ? guidance.text : null;
  const guidanceShown = magnitude !== null;
  const guidanceTone = attempted && !valid ? "error" : guidance.tone;
  const accountOptions = useMemo(() => activeAccounts.map((a) => ({ id: a.id, label: a.name })), [activeAccounts]);
  const rememberPayee = payee.trim();

  function invalidateParse() {
    draftGeneration.current += 1;
    setParsePending(false);
  }

  function changeOpen(nextOpen: boolean) {
    if (create.isPending) return;
    invalidateParse();
    onOpenChange(nextOpen);
  }

  const shownPath = useRef(pathname);
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    if (open) changeOpen(false);
  }, [pathname]);

  function openAddAccount() {
    changeOpen(false);
    setAddAccountOpen(true);
  }

  const focusOnStage = useRef(false);
  useEffect(() => {
    if (!focusOnStage.current) return;
    focusOnStage.current = false;
    (stage === "line" ? lineInputRef.current : stage === "draft" ? saveButtonRef.current : amountInputRef.current)?.focus();
  }, [stage]);
  function goTo(next: Stage) {
    invalidateParse();
    focusOnStage.current = true;
    setStageChosen(true);
    setStage(next);
  }
  useEffect(() => {
    if (!open || stageChosen || stage === autoStage || amount || payee.trim() || notes.trim()) return;
    focusOnStage.current = true;
    setStage(autoStage);
  }, [open, stageChosen, stage, autoStage, amount, payee, notes]);

  const lineTooLong = line.trim().length > LINE_MAX;
  const cannotLoad = launch.isError && !(launch.data && mayWait && !reachable);
  const notReady = !today || cannotLoad || activeAccounts.length === 0;
  const lineReady = Boolean(line.trim()) && !lineTooLong && !notReady;

  function parseLine() {
    const text = line.trim();
    if (!lineReady || parsePending) return;
    const generation = ++draftGeneration.current;
    setParsePending(true);
    parse.mutate(text, {
      onSuccess: (result) => {
        if (generation !== draftGeneration.current) return;
        setUnreadLine(null);
        setDraft(result);
        setSaveError(null);
        setAttempted(false);
        setTransferAccountId("");
        setAmount(formatMajorUnits(Math.abs(result.amountCents)));
        setDirection(result.isIncome ? "in" : "out");
        setPayee(result.payeeName ?? "");
        setNotes(result.notes ?? "");
        setDate(result.date ?? today ?? "");
        setDateTouched(true);
        if (result.accountId && activeAccounts.some((account) => account.id === result.accountId)) setChosenAccountId(result.accountId);
        setChosenCategoryId(launch.data?.categories.find((category) => category.id === result.categoryId)?.id);
        goTo("draft");
      },
      onError: (error) => {
        if (generation !== draftGeneration.current) return;
        const message = error instanceof ApiError && error.status < 500 ? error.message : "The model is not available.";
        setUnreadLine({ line: text, message });
        goTo("form");
      },
    });
  }

  function keep(expense: NewTransaction) {
    keepExpense(expense).then(() => {
      rememberAccount(expense.accountId);
      onOpenChange(false);
      toast.add({ title: "Kept on this device. It is sent when the server can be reached.", type: "success" });
    }, (reason: unknown) => {
      logged.current = false;
      setSaveError(reason instanceof Error ? reason.message : "Could not keep this expense. Try again.");
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (notReady || create.isPending || logged.current) return;
    draftGeneration.current += 1;
    setParsePending(false);
    if (!valid || magnitude === null) {
      setAttempted(true);
      if (!isIsoDate(date)) setServerDateError("Enter a date.");
      const firstInvalid = magnitude === null ? "qa-amount" : !accountValid ? "qa-account" : !isIsoDate(date) ? "qa-date"
        : !textValid ? (payee.trim().length > PAYEE_MAX && !isTransfer ? "qa-payee" : "qa-notes") : "qa-transfer-account";
      document.getElementById(firstInvalid)?.focus();
      return;
    }
    const amountCents = direction === "in" ? magnitude : -magnitude;
    setSaveError(null);
    setServerAmountError(null);
    setServerDateError(null);
    attempt.current ??= { id: crypto.randomUUID(), occurredAt: Date.now() };
    logged.current = true;
    const entry: NewTransaction = {
      id: attempt.current.id,
      accountId,
      amountCents,
      date,
      occurredAt: date === today ? attempt.current.occurredAt : null,
      categoryId: isTransfer ? null : categoryId,
      payeeName: isTransfer ? null : rememberPayee || null,
      notes: notes.trim() || null,
      transferAccountId: isTransfer ? transferAccountId : null,
      ...(draftTags(tags).length > 0 && { tags: draftTags(tags) }),
      ...(!cleared && { cleared }),
    };
    const canWait = mayWait && direction === "out";
    if (canWait && !reachable) return keep(entry);
    create.mutate(
      entry,
      {
        onSuccess: ({ transaction, changeId }) => {
          rememberAccount(accountId);
          onOpenChange(false);
          const ledger = launch.data;
          const category = ledger?.categories.find(c => c.id === transaction.categoryId);
          const { date, amountCents } = transaction;
          const moved = Boolean(transaction.transferGroupId);
          const refund = amountCents > 0 && category !== undefined && !isIncomeCategory(category.id);
          const name = moved && transaction.transferAccountId ? accountLabel(transaction.transferAccountId) : transaction.payeeName;
          const label = [name, fmtCents(Math.abs(amountCents))].filter(Boolean).join(" ");
          const elsewhere = ledger && (date < ledger.period.startDate || date > ledger.period.endDate);
          const title = `${moved ? "Transfer saved" : refund ? "Refund saved" : amountCents > 0 ? "Income saved" : "Saved"}${elsewhere ? ` for ${fullDate(date)}` : ""}: ${label}`;
          const shown = changeId ? trackChange({ changeId, label, title }) : toast.add({ title, type: "success" });
          const note = (action: string, to: string, text?: string) => {
            if (shown) toast.update(shown, { description: <ToastNote text={text} action={action} onAction={() => { toast.close(shown); navigate(to); }} /> });
          };
          const view = `/transactions?range=custom&start=${date}&end=${date}&transaction=${transaction.id}`;
          const received = ledger && amountCents > 0 && !moved && !refund && !elsewhere && date <= ledger.today
            && ledger.accounts.some(a => a.id === transaction.accountId && a.kind !== "credit_card");
          if (received) return note("Plan this money", "/budget?preview=payday");
          if (!category || amountCents > 0 || elsewhere) return note("View", view);
          // The link waits for the figure, so View never turns into Cover under a finger.
          categoryLeft(client, category.id).then((left) => !left ? note("View", view)
            : left.availableCents < 0 ? note("Cover", `/budget?cover=${category.id}`, `${category.name} is over by ${fmtCents(-left.availableCents)}.`)
              : note("View", view, `${category.name}: ${fmtCents(left.availableCents)} left.`),
          () => note("View", view));
        },
        onError: (err) => {
          if (canWait && err instanceof ApiError && (err.status === 0 || !isReachable())) return keep(entry);
          logged.current = false;
          const placed = formErrors(err, Object.fromEntries(Object.keys(SERVER_FIELD_LABEL).map((key) => [key, key])),
            "Could not log the transaction. Try again.");
          const named = Object.entries(placed.fields).filter(([key]) => key !== "date" && key !== "amountCents")
            .map(([key, message]) => `${SERVER_FIELD_LABEL[key]}: ${message}`);
          setServerAmountError(placed.fields.amountCents ?? null);
          setServerDateError(placed.fields.date ?? null);
          const unreachable = err instanceof ApiError && err.status === 0;
          // Every try has the same ID, so the server never books it twice.
          setSaveError(unreachable ? "Can’t reach the server, so this may not be saved yet. What you typed is still here. Trying again won’t log it twice."
            : [...named, ...(placed.form ? [placed.form] : [])].join(" "));
          // Something it names was deleted elsewhere. Load the lists again to show what is left.
          if (err instanceof ApiError && err.status === 422) void invalidateLedger(client);
        },
      },
    );
  }

  const payeeOptions = useMemo(() => (payees.data ?? []).map((p) => p.name), [payees.data]);
  const categoryGroups = useMemo(() => {
    const groups = launch.data?.categoryGroups ?? [];
    return buildCategoryGroups(launch.data?.categories ?? [],
      direction === "in" ? [...groups].sort((a, b) => Number(b.isIncome) - Number(a.isIncome)) : groups);
  }, [launch.data?.categories, launch.data?.categoryGroups, direction]);
  const onPayeeChange = (value: string) => { invalidateParse(); setPayee(value); };
  const onCategoryChange = (id: string | null) => { invalidateParse(); setChosenCategoryId(id); };
  const onAccountChange = (value: string) => { invalidateParse(); setChosenAccountId(value); };
  const onDateChange = (value: string) => { invalidateParse(); setDateTouched(true); setServerDateError(null); setDate(value); };
  const onAmountChange = (value: string) => { invalidateParse(); setServerAmountError(null); setAmount(value); };
  const onDirectionChange = (value: Direction) => { invalidateParse(); setDirection(value); };

  function startFromSuggestion(text: string) {
    invalidateParse();
    setLine(`${text} `);
    lineInputRef.current?.focus();
  }

  function fillFromSuggestion({ payeeName, accountId: usual }: EntrySuggestion) {
    onPayeeChange(payeeName);
    if (usual && activeAccounts.some((account) => account.id === usual)) setChosenAccountId(usual);
    amountInputRef.current?.focus();
  }

  const needsAccount = launch.data !== undefined && !launch.isError && activeAccounts.length === 0;
  const logLabel = refundOf && stage !== "line" ? "Log refund" : LOG_LABEL[stage === "line" || needsAccount ? "out" : direction];
  const unsaved = Boolean(line.trim() || amount.trim() || payee.trim() || notes.trim() || tags.text.trim() || tags.tags.length
    || chosenAccountId || transferAccountId || chosenCategoryId !== undefined || dateTouched || !cleared);
  const categoryNote = categoryDeleted
    ? <FieldError>The category you chose was deleted. Choose another, or save without one.</FieldError>
    : direction === "in" && categoryId === null
      ? <FieldDescription>Income doesn’t need one. For a refund, choose the category you spent from.</FieldDescription> : null;
  const description = needsAccount
    ? "Every transaction belongs to an account."
    : stage === "line"
      ? "Type one line, such as a payee, an amount, an account and a day. Press Enter."
      : stage === "draft"
        ? "Check the draft, then save."
        : isTransfer ? "Records money leaving one account and arriving in the other. Worthnook never touches your bank." : "Log money that left or came into an account.";

  const recent = (start: (item: EntrySuggestion) => void, className?: string) => suggestions.data?.length ? (
    <div className="flex flex-col gap-2">
      <p id="qa-suggestions-label" className="eyebrow">Start from a recent transaction</p>
      <Suggestions aria-labelledby="qa-suggestions-label" className={className}>
        {suggestions.data.map((item) => (
          <Suggestion key={item.text} suggestion={item.text} onClick={() => start(item)} disabled={parsePending} />
        ))}
      </Suggestions>
    </div>
  ) : null;

  // Outside the scrolling fields, so it is seen next to the button.
  const footerLines = (
    <>
      <p
        className={cn("shrink-0 text-sm empty:hidden", guidanceTone === "error" ? "text-destructive" : "text-muted-foreground")}
        id="qa-guidance"
        data-tone={guidanceTone}
      >
        {guidanceShown ? guidance.text : null}
      </p>
      {countedBefore ? <p role="status" className="shrink-0 text-sm text-warning">
        This date is before you added {countedBefore.name}. If its starting balance already includes this, saving counts it twice.
      </p> : null}
      {saveError ? <p role="alert" className="shrink-0 text-sm text-destructive">{saveError}</p> : null}
    </>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={changeOpen} unsaved={unsaved && !create.isPending}>
        <DialogContent initialFocus={() => {
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          return lineInputRef.current ?? amountInputRef.current;
        }} finalFocus={() => opener.current?.isConnected && opener.current !== document.body
          ? opener.current : document.querySelector<HTMLElement>('button[aria-label="Log expense"]') ?? false}
          className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-hidden sm:max-w-[36rem]">
          <DialogHeader className="shrink-0">
            <DialogTitle>{logLabel}</DialogTitle>
            <DialogDescription className={stage === "form" ? "max-sm:sr-only" : undefined}>{description}</DialogDescription>
          </DialogHeader>

          {cannotLoad ? <p role="alert" className="text-sm text-destructive">
            Could not load your ledger.{" "}
            <Button type="button" variant="link" size="sm" disabled={launch.isFetching} onClick={() => void launch.refetch()}>Retry</Button>
          </p> : !today ? <p role="status">Loading ledger…</p> : null}
          {needsAccount ? (
            <div className="flex flex-col gap-4">
              <p role="status">Add an account first. Then log the transaction in it.</p>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => changeOpen(false)}>Cancel</Button>
                <Button type="button" onClick={openAddAccount}>Add account</Button>
              </DialogFooter>
            </div>
          ) : stage === "line" ? (
            <div className="-mx-6 flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-6 py-1">
              <PromptInput onSubmit={parseLine} aria-label="Transaction line">
                <PromptInputTextarea
                  ref={lineInputRef}
                  id="qa-line"
                  aria-label="Transaction line"
                  placeholder="For example: coffee 4 yesterday card"
                  autoComplete="off"
                  value={line}
                  aria-invalid={lineTooLong || undefined}
                  aria-describedby={lineTooLong ? "qa-line-error" : undefined}
                  readOnly={parsePending}
                  onChange={(event) => { invalidateParse(); setLine(event.target.value); }}
                />
                <PromptInputFooter>
                  <PromptInputTools>
                    <Button type="button" variant="quiet" size="xs" onClick={() => goTo("form")}>
                      Use the form
                    </Button>
                    <span role="status" className="text-xs text-muted-foreground">{parsePending ? "Reading the line…" : null}</span>
                  </PromptInputTools>
                  <PromptInputSubmit pending={parsePending} disabled={!lineReady || parsePending}
                    aria-label={parsePending ? "Reading the line" : "Read the line"} />
                </PromptInputFooter>
              </PromptInput>
              {lineTooLong ? (
                <p id="qa-line-error" role="alert" className="text-sm text-destructive">
                  Use {LINE_MAX} characters or fewer. This line has {line.trim().length}.
                </p>
              ) : null}
              {recent((item) => startFromSuggestion(item.text))}
            </div>
          ) : stage === "draft" ? (
            <form onSubmit={submit} aria-busy={create.isPending} className="flex min-h-0 flex-1 flex-col gap-4">
              <div data-slot="qa-body" inert={create.isPending} className="-mx-6 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 py-1">
                <section aria-labelledby="qa-draft-line" className="flex flex-col gap-5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--motion)">
                  <div className="flex items-start justify-between gap-3">
                    <p id="qa-draft-line" className="flex min-w-0 flex-col gap-1 text-base break-words">
                      <span className="eyebrow">Draft from your line</span>
                      <span>“{line.trim()}”</span>
                    </p>
                    <Button type="button" variant="ghost" size="xs" onClick={() => goTo("line")}>Edit line</Button>
                  </div>
                  {draft && (draft.categorySource || draft.payeeSource) ? (
                    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-slot="qa-sources">
                      {draft.payeeSource ? <>Payee <SourceHint source={draft.payeeSource} /></> : null}
                      {draft.categorySource ? <>Category <SourceHint source={draft.categorySource} /></> : null}
                    </p>
                  ) : null}
                  {draft?.amountGrounding === "ungrounded" ? (
                    <p role="status" className="text-sm text-warning">The amount is not written in your line. Check it.</p>
                  ) : null}
                  {draft?.confidenceLevel === "low" ? (
                    <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge variant="warning">Low confidence</Badge>
                      Check each value before you save.
                    </p>
                  ) : null}
                  <Field>
                    <FieldLabel htmlFor="qa-amount">Amount</FieldLabel>
                    <div className="flex flex-wrap items-center gap-3">
                      <InputGroup size="lead" className="min-w-40 flex-1">
                        <InputGroupInput
                          ref={amountInputRef}
                          id="qa-amount"
                          type="text"
                          inputMode="decimal"
                          placeholder={amountPlaceholder()}
                          value={amount}
                          aria-invalid={amountError || serverAmountError ? true : undefined}
                          aria-describedby={amountError || serverAmountError ? "qa-amount-error" : undefined}
                          onChange={(event) => onAmountChange(event.target.value)}
                        />
                        <InputGroupAddon>
                          <InputGroupText>{currencySymbol()}</InputGroupText>
                        </InputGroupAddon>
                      </InputGroup>
                      <DirectionToggle direction={direction} onDirectionChange={onDirectionChange} directions={DRAFT_DIRECTIONS} />
                    </div>
                    <AmountPreview value={amount} />
                    <FieldError id="qa-amount-error">{amountError ?? serverAmountError}</FieldError>
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="qa-payee">Payee</FieldLabel>
                      <PayeeCombobox id="qa-payee" value={payee} onChange={onPayeeChange} options={payeeOptions} />
                    </Field>
                    <Field>
                      <CategoryLabel htmlFor="qa-category" remembered={categoryById(rememberedCategoryId)?.name} />
                      <CategoryPicker id="qa-category" value={categoryId} groups={categoryGroups} onChange={onCategoryChange} />
                      {categoryNote}
                    </Field>
                    <div className="flex flex-col gap-1">
                      <AccountSelect id="qa-account" label="Account" value={accountId} onChange={onAccountChange} accounts={accountOptions} />
                      {draft?.accountHint && !draft.accountId ? (
                        <p className="text-xs text-muted-foreground">No one account matches “{draft.accountHint}”. Choose the account.</p>
                      ) : null}
                    </div>
                    <Field>
                      <FieldLabel htmlFor="qa-date">Date</FieldLabel>
                      <DateField id="qa-date" value={date} onValueChange={onDateChange} error={serverDateError} required />
                    </Field>
                  </div>
                  {notes.trim() ? <dl><ReadOnlyFact label="Notes">{notes.trim()}</ReadOnlyFact></dl> : null}
                </section>
              </div>
              {footerLines}
              <DialogFooter data-slot="qa-footer" className="shrink-0">
                <Button type="button" variant="ghost" className="sm:me-auto" disabled={create.isPending} onClick={() => goTo("form")}>More fields</Button>
                <Button type="button" variant="ghost" className="max-sm:hidden" onClick={() => changeOpen(false)} disabled={create.isPending}>Cancel</Button>
                <Button ref={saveButtonRef} type="submit" disabled={notReady || create.isPending} aria-describedby="qa-guidance">
                  {create.isPending ? "Saving…" : logLabel}
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <form onSubmit={submit} aria-busy={create.isPending} className="flex min-h-0 flex-1 flex-col gap-4">
              <div data-slot="qa-body" inert={create.isPending} className="-mx-6 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 py-1">
                {unreadLine ? (
                  <Alert>
                    <AlertTitle>Could not read the line</AlertTitle>
                    <AlertDescription>
                      <p>{unreadLine.message} Fill in the fields.</p>
                      <p className="break-words">Your line: “{unreadLine.line}”</p>
                    </AlertDescription>
                  </Alert>
                ) : null}
                {!aiEnabled && direction !== "transfer" && !refundOf ? recent(fillFromSuggestion,
                  // One row on a phone, so the amount stays above the keyboard.
                  "max-sm:-mx-6 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-6 max-sm:py-1 max-sm:*:shrink-0") : null}
                <TransactionFields
                  idPrefix="qa"
                  amountRef={amountInputRef}
                  amount={amount}
                  onAmountChange={onAmountChange}
                  amountError={amountError ?? serverAmountError}
                  direction={direction}
                  onDirectionChange={onDirectionChange}
                  directions={DIRECTIONS}
                  date={date}
                  onDateChange={onDateChange}
                  dateError={serverDateError}
                  shape={isTransfer ? {
                    kind: "transfer",
                    fromId: accountId,
                    onFromChange: onAccountChange,
                    toId: transferAccountId,
                    onToChange: (value) => { invalidateParse(); setTransferAccountId(value); },
                    accounts: accountOptions,
                  } : {
                    kind: "flow",
                    payee,
                    onPayeeChange,
                    payeeOptions,
                    categoryId,
                    onCategoryChange,
                    categoryRemembered: rememberedCategoryId !== null,
                    categoryNote,
                    categories: launch.data?.categories ?? [],
                    categoryGroups,
                    accountId,
                    onAccountChange,
                    accounts: accountOptions,
                  }}
                  notes={notes}
                  onNotesChange={(value) => { invalidateParse(); setNotes(value); }}
                  tags={tags}
                  onTagsChange={(value) => { invalidateParse(); setTags(value); }}
                />

                <Field orientation="horizontal">
                  <Checkbox id="qa-cleared" checked={cleared} onCheckedChange={(checked) => { invalidateParse(); setCleared(checked); }} />
                  <FieldContent>
                    <FieldLabel htmlFor="qa-cleared">Cleared</FieldLabel>
                    <FieldDescription>Untick this if your bank has not posted it yet.</FieldDescription>
                  </FieldContent>
                </Field>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {aiEnabled ? (
                    <Button type="button" variant="link" size="flush" onClick={() => goTo("line")}>Type a line instead</Button>
                  ) : null}
                </div>
              </div>
              {footerLines}
              <DialogFooter data-slot="qa-footer" className="shrink-0">
                <Button type="button" variant="ghost" className="max-sm:hidden" onClick={() => changeOpen(false)} disabled={create.isPending}>
                  Cancel
                </Button>
                <Button type="submit" disabled={notReady || create.isPending} aria-describedby="qa-guidance">
                  {create.isPending ? "Saving…" : logLabel}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <AccountDialog account={null} open={addAccountOpen} onOpenChange={setAddAccountOpen} />
    </>
  );
}
