import { useEffect, useMemo, useRef, useState } from "react";

import { Link, useLocation, useNavigate } from "react-router";
import { FileUp } from "lucide-react";
import { useHouseholdToday } from "@/api/householdToday";
import { buildCategoryGroups } from "@/pages/transactions/filters";
import { useAccounts } from "@/api/accounts";
import { useCategories, useCategoryGroups } from "@/api/categories";
import { usePayeeSuggestions, usePayees } from "@/api/payees";
import { useRecategorise } from "@/api/rules";
import { useCreateTag, useTags } from "@/api/tags";
import { useCategorySuggestion, useCreateTransaction, useSetTransactionTags } from "@/api/transactions";
import { useUsers } from "@/api/users";
import { useParseQuickEntry, type QuickEntryDraft } from "@/api/ai";
import { useSignedIn } from "@/hooks/useSession";
import {
  currencyDigitsIn, currencyMinorDigits, currencySymbol, fmtCentsIn, formatMajorUnits, majorUnitErrorText,
  readMajorUnits, readMajorUnitsIn, type MajorUnitReading,
} from "@/lib/money";
import { ApiError, formErrors } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { TransactionTag } from "@/lib/types";
import { AccountSelect, DirectionToggle, PayeeCombobox, ReadOnlyFact, TransactionFields, type Direction } from "@/components/TransactionFields";
import { CategoryPicker } from "@/components/CategoryPicker";
import { AddAccountDialog } from "@/components/accounts/AddAccountDialog";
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
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";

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

const DIRECTIONS: readonly Direction[] = ["out", "in", "transfer"];

/** The server's `nameField` and `textField` limits. */
const PAYEE_MAX = 200;
const NOTES_MAX = 2000;
/** The quick-entry parser's `text` limit. */
const LINE_MAX = 2000;

/** One verb for the dialog and its save button, so In and Transfer never say "expense". */
const LOG_LABEL: Record<Direction, string> = { out: "Log expense", in: "Log income", transfer: "Log transfer" };

// Request keys the server may refuse, and the field name a person sees.
const SERVER_FIELD_LABEL: Readonly<Record<string, string>> = {
  amountCents: "Amount", payeeName: "Payee", notes: "Notes", date: "Date", accountId: "Account", transferAccountId: "To",
};
const DRAFT_DIRECTIONS: readonly Direction[] = ["out", "in"];

/**
 * With AI on it opens on a one-sentence line the server reads into a draft.
 * With AI off, or an unreadable line, it is the structured form, so there is
 * always a way to save.
 */
type Stage = "line" | "draft" | "form";

/**
 * What this entry will record, signed, or the one thing still missing. The
 * amount is typed unsigned and the direction sets its sign, so this shows the
 * figure the ledger will hold. A `hint` is an unfilled field, an `error` a
 * present bad value. Not a live region (it changes per keystroke): submit points
 * at it with aria-describedby.
 */
export function quickAddGuidance({
  direction,
  amount,
  digits,
  currencyCode,
  accountName,
  transferAccountName,
  sameAccount,
  payee = "",
  notes = "",
}: {
  direction: Direction;
  /** The typed amount, read at the account currency's scale. */
  amount: MajorUnitReading;
  /** The scale the amount was read at, for the error text. */
  digits: number;
  currencyCode: string;
  accountName: string | null;
  transferAccountName: string | null;
  sameAccount: boolean;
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
  const figure = fmtCentsIn(amount.minor, currencyCode);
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
    text: direction === "in"
      ? `Records ${figure} arriving in ${accountName}.`
      : `Records -${figure} leaving ${accountName}.`,
    tone: "hint",
  };
}

export function QuickAddDialog({
  open,
  onOpenChange,
  initialLine,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** A one-line entry to start from, such as the assistant's "450 swiggy yesterday". */
  initialLine?: string;
}) {
  const connected = useSignedIn();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const todayQ = useHouseholdToday(connected);
  const groups = useCategoryGroups(connected);
  const accounts = useAccounts(connected);
  const categories = useCategories(connected);
  const payees = usePayees(connected);
  const tags = useTags(connected);
  const create = useCreateTransaction();
  const setTags = useSetTransactionTags();
  const createTag = useCreateTag();
  const recategorise = useRecategorise();
  const parse = useParseQuickEntry();
  const users = useUsers(connected);
  const suggestions = usePayeeSuggestions(open && connected && users.aiEnabled);
  const [stage, setStage] = useState<Stage>("form");
  const autoStage: Stage = users.aiEnabled ? "line" : "form";
  const [openSeen, setOpenSeen] = useState(false);
  // True once the person or a parse moved the entry; before that the stage follows
  // whether AI is on, which can arrive after the dialog opens.
  const [stageChosen, setStageChosen] = useState(false);
  // Set before the request, so an Enter and a click in the same close animation book one row.
  const logged = useRef(false);
  // The stage is chosen during the opening render so the first frame and initial focus are right.
  if (open !== openSeen) {
    setOpenSeen(open);
    if (open) {
      setStage(autoStage);
      setStageChosen(false);
      logged.current = false;
    }
  }
  const [line, setLine] = useState("");
  const [unreadLine, setUnreadLine] = useState<{ line: string; message: string } | null>(null);
  const draftGeneration = useRef(0);
  const [parsePending, setParsePending] = useState(false);
  const [draft, setDraft] = useState<QuickEntryDraft | null>(null);
  const lineInputRef = useRef<HTMLTextAreaElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);

  const activeAccounts = useMemo(() => (accounts.data ?? []).filter((a) => !a.archived), [accounts.data]);

  const [amount, setAmount] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [direction, setDirection] = useState<Direction>("out");
  const [accountId, setAccountId] = useState("");
  const [transferAccountId, setTransferAccountId] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [payee, setPayee] = useState("");
  const [date, setDate] = useState("");
  const [dateTouched, setDateTouched] = useState(false);
  const [notes, setNotes] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [createdTags, setCreatedTags] = useState<TransactionTag[]>([]);
  const [remember, setRemember] = useState(false);
  const [serverAmountError, setServerAmountError] = useState(false);
  const [serverDateError, setServerDateError] = useState<string | null>(null);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  // The account just added from inside Log, which Log selects when it reopens.
  const addedAccountId = useRef<string | null>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const isTransfer = direction === "transfer";

  // Live default category for this payee, as the server applies on save.
  const suggestion = useCategorySuggestion(isTransfer ? "" : payee, notes, open && connected).data;
  useEffect(() => {
    // Only fill a field the person has not touched, and never overwrite a pick.
    if (!open || categoryTouched || isTransfer) return;
    if (suggestion && categoryId !== suggestion.categoryId) setCategoryId(suggestion.categoryId);
  }, [suggestion, open, categoryTouched, isTransfer, categoryId]);

  useEffect(() => {
    draftGeneration.current += 1;
    setParsePending(false);
    if (!open) return;
    setLine(initialLine ?? "");
    setUnreadLine(null);
    setDraft(null);
    setAmount("");
    setAmountTouched(false);
    setAttempted(false);
    setSaveError(null);
    setServerAmountError(false);
    setServerDateError(null);
    setDirection("out");
    setCategoryId(null);
    setCategoryTouched(false);
    setPayee("");
    setDate(todayQ.today ?? "");
    setDateTouched(false);
    setNotes("");
    setTagIds([]);
    setCreatedTags([]);
    setRemember(false);
    setAccountId(addedAccountId.current ?? lastAccountId(activeAccounts.map((a) => a.id)) ?? activeAccounts[0]?.id ?? "");
    addedAccountId.current = null;
    setTransferAccountId("");
  }, [open]);

  useEffect(() => {
    // Functional, so a pick the open reset made in this same commit is kept.
    const first = activeAccounts[0];
    if (open && !accountId && first) setAccountId((current) => current || first.id);
  }, [open, accountId, accounts.data]);

  useEffect(() => {
    if (open && !dateTouched && todayQ.today) setDate(todayQ.today);
  }, [open, dateTouched, todayQ.today]);

  // The amount is read at the chosen account's frozen scale, never a guessed one.
  const selectedAccount = activeAccounts.find((account) => account.id === accountId);
  const amountCurrency = selectedAccount?.currencyCode ?? null;
  const amountDigits = (amountCurrency ? currencyDigitsIn(amountCurrency) : null) ?? currencyMinorDigits();
  const amountReading = amountCurrency ? readMajorUnitsIn(amount, amountCurrency) : readMajorUnits(amount);
  const magnitude = amountReading.ok ? amountReading.minor : null;
  const destinationValid = Boolean(transferAccountId) && transferAccountId !== accountId;
  const textValid = (isTransfer || payee.trim().length <= PAYEE_MAX) && notes.trim().length <= NOTES_MAX;
  const valid = magnitude !== null && Boolean(accountId) && (!isTransfer || destinationValid) && textValid;
  const accountLabel = (id: string) => activeAccounts.find((a) => a.id === id)?.name ?? null;
  const guidance = quickAddGuidance({
    direction,
    amount: amountReading,
    digits: amountDigits,
    currencyCode: amountCurrency ?? "",
    accountName: accountId ? accountLabel(accountId) : null,
    transferAccountName: transferAccountId ? accountLabel(transferAccountId) : null,
    sameAccount: Boolean(transferAccountId) && transferAccountId === accountId,
    payee,
    notes,
  });
  const guidanceShown = amount.trim() !== "" || amountTouched || attempted || !textValid;
  const guidanceTone = attempted && !valid ? "error" : guidance.tone;
  const amountFlagged = (guidanceShown && magnitude === null) || serverAmountError;
  const accountOptions = useMemo(() => activeAccounts.map((a) => ({ id: a.id, label: a.name })), [activeAccounts]);
  const availableTags = useMemo(() => {
    const byId = new Map<string, TransactionTag>();
    for (const tag of tags.data ?? []) byId.set(tag.id, tag);
    for (const tag of createdTags) byId.set(tag.id, tag);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [tags.data, createdTags]);
  const rememberPayee = payee.trim();

  function invalidateParse() {
    draftGeneration.current += 1;
    setParsePending(false);
  }

  function changeOpen(nextOpen: boolean) {
    invalidateParse();
    onOpenChange(nextOpen);
  }

  // A link inside the dialog, such as the category picker's way to Plan, leaves the page, so Log closes.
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

  // Focus goes where the next keystroke belongs: the line, Save on a fresh draft, Amount on the form.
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
  const lineReady = Boolean(line.trim()) && !lineTooLong && Boolean(todayQ.today) && !accounts.isLoading && !accounts.isError && activeAccounts.length > 0;

  function parseLine() {
    const text = line.trim();
    if (!lineReady || parsePending) return;
    const generation = ++draftGeneration.current;
    setParsePending(true);
    parse.mutate({
      text,
      today: todayQ.today ?? "",
      minorDigits: currencyMinorDigits(),
      accounts: activeAccounts.map(({ id, name }) => ({ id, name })),
      categories: (categories.data ?? []).map(({ id, name }) => ({ id, name })),
      payees: (payees.data ?? []).map(({ name }) => ({ name })),
    }, {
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
        setDate(result.date ?? todayQ.today ?? "");
        setDateTouched(true);
        if (result.accountId && activeAccounts.some((account) => account.id === result.accountId)) setAccountId(result.accountId);
        setCategoryId(result.categoryId && categories.data?.some((category) => category.id === result.categoryId) ? result.categoryId : null);
        setCategoryTouched(false);
        goTo("draft");
      },
      onError: (error) => {
        if (generation !== draftGeneration.current) return;
        // A refusal has a reason the person can act on; a server or model failure only has a status.
        const message = error instanceof ApiError && error.status < 500 ? error.message : "The model is not available.";
        setUnreadLine({ line: text, message });
        goTo("form");
      },
    });
  }

  async function createTagNamed(name: string): Promise<TransactionTag | null> {
    try {
      const { tag } = await createTag.mutateAsync({ name });
      setCreatedTags((current) => current.some((item) => item.id === tag.id) ? current : [...current, tag]);
      return tag;
    } catch (err) {
      toast.add({ title: err instanceof Error ? err.message : "Could not create the tag. Try again.", type: "error" });
      return null;
    }
  }

  const notReady = !connected || !todayQ.today || accounts.isLoading || accounts.isError || activeAccounts.length === 0;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (notReady || create.isPending || logged.current) return;
    draftGeneration.current += 1;
    setParsePending(false);
    if (!valid || magnitude === null) {
      setAttempted(true);
      const firstInvalid = magnitude === null ? "qa-amount" : !accountId ? "qa-account"
        : !textValid ? (payee.trim().length > PAYEE_MAX && !isTransfer ? "qa-payee" : "qa-notes") : "qa-transfer-account";
      document.getElementById(firstInvalid)?.focus();
      return;
    }
    const amountCents = direction === "in" ? magnitude : -magnitude;
    setSaveError(null);
    setServerAmountError(false);
    setServerDateError(null);
    logged.current = true;
    const relearnCategoryId = remember && !isTransfer && rememberPayee ? categoryId : null;
    create.mutate(
      {
        accountId,
        amountCents,
        date,
        ...(date === todayQ.today ? { occurredAt: Date.now() } : {}),
        ...(isTransfer ? { categoryId: null } : categoryTouched
          ? { categoryId }
          : draft?.categoryId && draft.payeeName?.trim() === payee.trim()
            ? { categoryHintId: draft.categoryId } : {}),
        payeeName: isTransfer ? null : rememberPayee || null,
        notes: notes.trim() || null,
        transferAccountId: isTransfer ? transferAccountId : null,
      },
      {
        onSuccess: ({ transaction }) => {
          rememberAccount(accountId);
          onOpenChange(false);
          toast.add({ title: "Transaction logged", type: "success", actionProps: {
            children: "View",
            onClick: () => navigate(`/transactions?range=custom&start=${date}&end=${date}&transaction=${transaction.id}`),
          } });
          // Tags and the relearn need the stored row, so they follow the create.
          if (tagIds.length > 0) {
            setTags.mutate({ id: transaction.id, tagIds }, {
              onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Tags not saved. Add them to the transaction.", type: "error" }),
            });
          }
          if (relearnCategoryId !== null) {
            recategorise.mutate({ id: transaction.id, categoryId: relearnCategoryId, relearn: true }, {
              onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Category not remembered. Try again.", type: "error" }),
            });
          }
        },
        onError: (err) => {
          logged.current = false;
          const placed = formErrors(err, Object.fromEntries(Object.keys(SERVER_FIELD_LABEL).map((key) => [key, key])),
            "Could not log the transaction. Try again.");
          // The date has its own line under the field; the rest are named in the footer.
          const named = Object.entries(placed.fields).filter(([key]) => key !== "date")
            .map(([key, message]) => `${SERVER_FIELD_LABEL[key]}: ${message}`);
          setServerAmountError(placed.fields.amountCents !== undefined);
          setServerDateError(placed.fields.date ?? null);
          setSaveError([...named, ...(placed.form ? [placed.form] : [])].join(" "));
        },
      },
    );
  }

  const payeeOptions = useMemo(() => (payees.data ?? []).map((p) => p.name), [payees.data]);
  const categoryGroups = buildCategoryGroups(categories.data ?? [], groups.data ?? []);
  const onPayeeChange = (value: string) => { invalidateParse(); setDraft(null); setPayee(value); if (!categoryTouched) setCategoryId(null); };
  const onCategoryChange = (id: string | null) => { invalidateParse(); setCategoryTouched(true); setCategoryId(id); };
  const onAccountChange = (value: string) => { invalidateParse(); setAccountId(value); };
  const onDateChange = (value: string) => { invalidateParse(); setDateTouched(true); setServerDateError(null); setDate(value); };
  const onAmountChange = (value: string) => { invalidateParse(); setServerAmountError(false); setAmount(value); };
  const onDirectionChange = (value: Direction) => { invalidateParse(); setDirection(value); };

  function startFromSuggestion(text: string) {
    invalidateParse();
    setLine(`${text} `);
    lineInputRef.current?.focus();
  }

  const needsAccount = connected && accounts.data !== undefined && !accounts.isError && activeAccounts.length === 0;
  const logLabel = LOG_LABEL[stage === "line" || needsAccount ? "out" : direction];
  const description = needsAccount
    ? "Every transaction belongs to an account."
    : stage === "line"
      ? "Type one line, such as a payee, an amount, an account and a day. Press Enter."
      : stage === "draft"
        ? "Check the draft, then save."
        : isTransfer ? "Creates both legs of the transfer." : "Log money that left or came into an account.";

  const uploadLink = (
    <Link to="/import" onClick={() => changeOpen(false)}
      className="focus-ring inline-flex items-center gap-1.5 rounded-sm text-sm text-muted-foreground hover:text-foreground">
      <FileUp className="size-4" aria-hidden="true" />
      Upload a statement
    </Link>
  );

  const guidanceLine = (
    <>
      <p
        className={cn("min-h-5 text-sm", guidanceTone === "error" ? "text-destructive" : "text-muted-foreground")}
        id="qa-guidance"
        data-tone={guidanceTone}
      >
        {guidanceShown ? guidance.text : null}
      </p>
      {saveError ? <p role="alert" className="text-sm text-destructive">{saveError}</p> : null}
    </>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent initialFocus={() => {
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          return lineInputRef.current ?? amountInputRef.current;
        }} finalFocus={() => opener.current?.isConnected && opener.current !== document.body
          ? opener.current : document.querySelector<HTMLElement>('button[aria-label="Log expense"], button[aria-label="Log an expense"]') ?? false}
          className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-hidden sm:max-w-[36rem]">
          <DialogHeader className="shrink-0">
            <DialogTitle>{logLabel}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          {todayQ.isError ? <p role="alert" className="text-sm text-destructive">
            Could not load the household date.{" "}
            <Button type="button" variant="link" size="sm" onClick={() => void todayQ.refetch()}>Retry</Button>
          </p> : !todayQ.today ? <p role="status">Loading household date…</p> : null}
          {accounts.isError ? <p role="alert" className="text-sm text-destructive">
            Could not load accounts.{" "}
            <Button type="button" variant="link" size="sm" disabled={accounts.isFetching} onClick={() => void accounts.refetch()}>Retry accounts</Button>
          </p> : accounts.isLoading ? <p role="status">Loading accounts…</p> : null}

          {needsAccount ? (
            <div className="flex flex-col gap-4">
              <p role="status">Add an account first. Then log the transaction in it.</p>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => changeOpen(false)}>Cancel</Button>
                <Button type="button" onClick={openAddAccount}>Add account</Button>
              </DialogFooter>
            </div>
          ) : stage === "line" ? (
            <div className="-mx-6 flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-1">
              <PromptInput onSubmit={parseLine} aria-label="Transaction line">
                <PromptInputTextarea
                  ref={lineInputRef}
                  id="qa-line"
                  aria-label="Transaction line"
                  placeholder="For example: swiggy 340 yesterday hdfc card"
                  autoComplete="off"
                  value={line}
                  aria-invalid={lineTooLong || undefined}
                  aria-describedby={lineTooLong ? "qa-line-error" : undefined}
                  readOnly={parsePending}
                  onChange={(event) => { invalidateParse(); setLine(event.target.value); }}
                />
                <PromptInputFooter>
                  <PromptInputTools>
                    <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => goTo("form")}>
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
              {suggestions.data && suggestions.data.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <p id="qa-suggestions-label" className="eyebrow">Start from a recent entry</p>
                  <Suggestions aria-labelledby="qa-suggestions-label">
                    {suggestions.data.map((item) => (
                      <Suggestion key={item.text} suggestion={item.text} onClick={startFromSuggestion} disabled={parsePending} />
                    ))}
                  </Suggestions>
                </div>
              ) : null}
              <div>{uploadLink}</div>
            </div>
          ) : stage === "draft" ? (
            <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4">
              <div data-slot="qa-body" className="-mx-6 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-1">
                <section aria-labelledby="qa-draft-line" className="flex flex-col gap-5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
                  <div className="flex items-start justify-between gap-3">
                    <p id="qa-draft-line" className="flex min-w-0 flex-col gap-1 text-base break-words">
                      <span className="eyebrow">Draft from your line</span>
                      <span>“{line.trim()}”</span>
                    </p>
                    <Button type="button" variant="ghost" size="xs" onClick={() => goTo("line")}>Edit line</Button>
                  </div>
                  {draft?.confidenceLevel === "low" ? (
                    <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge variant="warning">Low confidence</Badge>
                      Check each value before you save.
                    </p>
                  ) : null}
                  <Field>
                    <FieldLabel htmlFor="qa-amount">Amount</FieldLabel>
                    <div className="flex flex-wrap items-center gap-3">
                      <InputGroup className="h-16 min-w-40 flex-1">
                        <InputGroupInput
                          ref={amountInputRef}
                          id="qa-amount"
                          type="text"
                          inputMode="decimal"
                          placeholder="0.00"
                          value={amount}
                          aria-invalid={amountFlagged || undefined}
                          aria-describedby={amountFlagged ? "qa-guidance" : undefined}
                          onChange={(event) => onAmountChange(event.target.value)}
                          onBlur={() => setAmountTouched(true)}
                          className="figure text-4xl md:text-4xl"
                        />
                        <InputGroupAddon>
                          <InputGroupText className="text-2xl font-light">{currencySymbol()}</InputGroupText>
                        </InputGroupAddon>
                        <InputGroupAddon align="inline-end">
                          <InputGroupText id="qa-currency">
                            {selectedAccount?.currencyCode ?? "No account"}
                          </InputGroupText>
                        </InputGroupAddon>
                      </InputGroup>
                      <DirectionToggle direction={direction} onDirectionChange={onDirectionChange} directions={DRAFT_DIRECTIONS} />
                    </div>
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="qa-payee">Payee</FieldLabel>
                      <PayeeCombobox id="qa-payee" value={payee} onChange={onPayeeChange} options={payeeOptions} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="qa-category">Category</FieldLabel>
                      <CategoryPicker id="qa-category" value={categoryId} groups={categoryGroups} onChange={onCategoryChange} />
                    </Field>
                    <div className="flex flex-col gap-1">
                      <AccountSelect id="qa-account" label="Account" value={accountId} onChange={onAccountChange} accounts={accountOptions} />
                      {draft?.accountHint && !draft.accountId ? (
                        <p className="text-xs text-muted-foreground">No one account matches “{draft.accountHint}”. Choose the account.</p>
                      ) : null}
                    </div>
                    <Field>
                      <FieldLabel htmlFor="qa-date">Date</FieldLabel>
                      <DateField id="qa-date" value={date} onValueChange={onDateChange} required />
                      {serverDateError ? <FieldError id="qa-date-error">{serverDateError}</FieldError> : null}
                    </Field>
                  </div>
                  {notes.trim() ? <dl><ReadOnlyFact label="Notes">{notes.trim()}</ReadOnlyFact></dl> : null}
                </section>
                {guidanceLine}
              </div>
              <DialogFooter data-slot="qa-footer" className="shrink-0">
                <Button type="button" variant="ghost" className="sm:mr-auto" onClick={() => goTo("form")}>More fields</Button>
                <Button type="button" variant="ghost" onClick={() => changeOpen(false)} disabled={create.isPending}>Cancel</Button>
                <Button ref={saveButtonRef} type="submit" disabled={notReady || create.isPending} aria-describedby="qa-guidance">
                  {create.isPending ? "Saving…" : logLabel}
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4">
              <div data-slot="qa-body" className="-mx-6 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-1">
                {unreadLine ? (
                  <Alert>
                    <AlertTitle>Could not read the line</AlertTitle>
                    <AlertDescription>
                      <p>{unreadLine.message} Fill in the fields.</p>
                      <p className="break-words">Your line: “{unreadLine.line}”</p>
                    </AlertDescription>
                  </Alert>
                ) : null}
                <TransactionFields
                  idPrefix="qa"
                  amountRef={amountInputRef}
                  amount={amount}
                  onAmountChange={onAmountChange}
                  onAmountBlur={() => setAmountTouched(true)}
                  amountInvalid={amountFlagged}
                  amountDescribedBy={amountFlagged ? "qa-guidance" : undefined}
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
                    categories: categories.data ?? [],
                    categoryGroups,
                    remember: rememberPayee && categoryId !== null
                      ? { payeeName: rememberPayee, pressed: remember, onClick: () => { invalidateParse(); setRemember((current) => !current); } }
                      : null,
                    accountId,
                    onAccountChange,
                    accounts: accountOptions,
                  }}
                  notes={notes}
                  onNotesChange={(value) => { invalidateParse(); setNotes(value); }}
                  tags={{ available: availableTags, selectedIds: tagIds, onChange: (ids) => { invalidateParse(); setTagIds(ids); }, onCreate: createTagNamed, busy: createTag.isPending }}
                />

                {guidanceLine}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {users.aiEnabled ? (
                    <Button type="button" variant="link" size="sm" className="px-0" onClick={() => goTo("line")}>Type a line instead</Button>
                  ) : null}
                  {uploadLink}
                </div>
              </div>
              <DialogFooter data-slot="qa-footer" className="shrink-0">
                <Button type="button" variant="ghost" onClick={() => changeOpen(false)} disabled={create.isPending}>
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
      <AddAccountDialog open={addAccountOpen} onOpenChange={setAddAccountOpen}
        onCreated={(account) => { addedAccountId.current = account.id; onOpenChange(true); }} />
    </>
  );
}
