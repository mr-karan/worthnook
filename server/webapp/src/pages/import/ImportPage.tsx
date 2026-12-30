import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker } from "react-router";
import { useQueryClient } from "@tanstack/react-query";

import { useAccounts, useUpdateAccount } from "@/api/accounts";
import { useAuthStatus } from "@/api/auth";
import { invalidateLedger, useBootstrap } from "@/api/ledger";
import { useUpdateSettings } from "@/api/settings";
import { PageHeader } from "@/components/PageHeader";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import type { AccountKind } from "@/lib/types";
import { isCardPaymentGroup } from "@/pages/transactions/filters";
import {
  defaultAccountName,
  detectCsv,
  type DetectedColumns,
  redetectFromSettings,
} from "./detect";
import { type DescribedImportError, describeImportError } from "./errors";
import { type AccountDraft, parseOpeningBalance, StepAccounts } from "./StepAccounts";
import {
  type CategoryDecision,
  type ExistingCategoryOption,
  type FileCategoryOption,
  type InflowDecision,
  inflowComplete,
  normalizeName,
  StepDecisions,
} from "./StepDecisions";
import { type FileFormatState, StepFile } from "./StepFile";
import { ImportDoneCard, StepPreview } from "./StepPreview";
import type {
  AccountChoicePayload,
  CategoryChoicePayload,
  CsvColumnMapping,
  ImportChoicesPayload,
  ImportEntry,
  ImportPreviewReport,
  ImportSavedResult,
  InflowChoicePayload,
  PendingEntry,
  RefusedIssue,
} from "./types";

const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;

type Step = 1 | 2 | 3 | 4 | "done";

const EMPTY_FORMAT: FileFormatState = {
  encoding: "utf-8",
  delimiter: ",",
  headerRow: 1,
  dateOrder: "YMD",
  dateOrderAmbiguous: false,
  ambiguousDateSample: null,
  decimal: ".",
  grouping: "",
  flipSign: false,
};

const EMPTY_COLUMNS: DetectedColumns = {
  amountMode: "single",
  accountMode: "fixed",
  fixedAccount: "Bank account",
};

function buildColumnMapping(columns: DetectedColumns): { mapping: CsvColumnMapping | null; duplicateError: string | null } {
  if (columns.date === undefined) return { mapping: null, duplicateError: null };
  if (columns.amountMode === "single" && columns.amount === undefined) return { mapping: null, duplicateError: null };
  if (columns.amountMode === "split" && (columns.out === undefined || columns.in === undefined)) {
    return { mapping: null, duplicateError: null };
  }
  if (columns.accountMode === "column" && columns.account === undefined) return { mapping: null, duplicateError: null };
  if (columns.accountMode === "fixed" && !columns.fixedAccount.trim()) return { mapping: null, duplicateError: null };

  const mapping: CsvColumnMapping = {
    date: columns.date,
    ...(columns.amountMode === "single" ? { amount: columns.amount } : { out: columns.out, in: columns.in }),
    ...(columns.accountMode === "column" ? { account: columns.account } : { fixedAccount: columns.fixedAccount.trim() }),
    ...(columns.payee !== undefined ? { payee: columns.payee } : {}),
    ...(columns.category !== undefined ? { category: columns.category } : {}),
    ...(columns.category !== undefined && columns.categoryGroup !== undefined ? { categoryGroup: columns.categoryGroup } : {}),
    ...(columns.note !== undefined ? { note: columns.note } : {}),
    ...(columns.cleared !== undefined ? { cleared: columns.cleared } : {}),
    ...(columns.currency !== undefined ? { currency: columns.currency } : {}),
    ...(columns.transferAccount !== undefined ? { transferAccount: columns.transferAccount } : {}),
  };

  const indexes = Object.values(mapping).filter((v): v is number => typeof v === "number");
  if (new Set(indexes).size !== indexes.length) {
    return { mapping: null, duplicateError: "Choose each column only once." };
  }
  return { mapping, duplicateError: null };
}

function fileSettings(choices: string | null) {
  if (!choices) return null;
  const parsed = JSON.parse(choices) as ImportChoicesPayload;
  return JSON.stringify("csv" in parsed ? parsed.csv : parsed.currency);
}

/** Actual exports a zip, and a zip starts with these two letters. */
const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;

/** No file says what kind an account is, so its name gives the first suggestion. A debit card spends from a bank account. */
function guessKind(name: string): AccountKind {
  if (/\b(card|credit(?! union)|visa|amex|mastercard)\b/i.test(name) && !/\b(debit|prepaid)\b/i.test(name)) return "credit_card";
  if (/\bsavings?\b/i.test(name)) return "savings";
  return /\b(cash|wallet)\b/i.test(name) ? "cash" : "checking";
}

function LeaveGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (blocker.state !== "blocked") return null;
  return (
    <AlertDialog open onOpenChange={open => { if (!open) blocker.reset(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave import?</AlertDialogTitle>
          <AlertDialogDescription>Your chosen file and decisions will be cleared.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => blocker.reset()}>Stay</AlertDialogCancel>
          <AlertDialogAction onClick={() => blocker.proceed()}>Leave</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ImportPage() {
  const auth = useAuthStatus();
  const boot = useBootstrap();
  const accountsQ = useAccounts(auth.data?.user?.role === "owner" && auth.data.authenticated !== false && !auth.data.demo);
  const updateAccount = useUpdateAccount();
  const updateSettings = useUpdateSettings();
  const client = useQueryClient();

  const [step, setStep] = useState<Step>(1);
  const [file, setFile] = useState<File | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [isBudget, setIsBudget] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [format, setFormat] = useState<FileFormatState>(EMPTY_FORMAT);
  const [headers, setHeaders] = useState<{ name: string; samples: string[] }[]>([]);
  const [columns, setColumns] = useState<DetectedColumns>(EMPTY_COLUMNS);
  const [fromYnab, setFromYnab] = useState(false);
  const [useStarting, setUseStarting] = useState(true);

  const [accountDrafts, setAccountDrafts] = useState<Record<string, AccountDraft>>({});
  /** What a person chose, or a default. `new_expense` is the default for a new category. */
  const [savedDecisions, setCategoryDecisions] = useState<Record<string, CategoryDecision>>({});
  const [inflowOnlyCategories, setInflowOnlyCategories] = useState<Map<string, number>>(() => new Map());
  const [inflowEntries, setInflowEntries] = useState<Map<number, ImportEntry>>(() => new Map());
  const [savedInflows, setInflowDecisions] = useState<Record<number, InflowDecision>>({});
  const [transferEntries, setTransferEntries] = useState<Map<number, ImportEntry>>(() => new Map());
  const [pairs, setPairs] = useState<[number, number][]>([]);
  const [ordinary, setOrdinary] = useState<number[]>([]);
  const [badRows, setBadRows] = useState<Map<number, RefusedIssue>>(() => new Map());
  const [leaveOut, setLeaveOut] = useState<number[]>([]);
  const [duplicateRows, setDuplicateRows] = useState<Map<number, PendingEntry & { matchId: string }>>(() => new Map());
  const [keepDuplicates, setKeepDuplicates] = useState<number[]>([]);
  const [deletedRows, setDeletedRows] = useState<Map<number, PendingEntry>>(() => new Map());
  const [restoreDeleted, setRestoreDeleted] = useState<number[]>([]);

  const [preview, setPreview] = useState<ImportPreviewReport | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<DescribedImportError | null>(null);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [previewedKey, setPreviewedKey] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [importError, setImportError] = useState<DescribedImportError | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [savedResult, setSavedResult] = useState<ImportSavedResult | null>(null);
  const [savedAccounts, setSavedAccounts] = useState<ImportPreviewReport["accounts"]>([]);
  const [undoing, setUndoing] = useState(false);
  const [undone, setUndone] = useState(false);
  const [undoError, setUndoError] = useState<unknown>(null);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const duplicatesRef = useRef<HTMLElement>(null);
  const mountedStep = useRef<Step>(1);
  const previewAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (mountedStep.current !== step) {
      mountedStep.current = step;
      headingRef.current?.focus();
    }
  }, [step]);

  const currencyCode = auth.data?.currencyCode ?? "INR";
  const minorDigits = auth.data?.minorDigits ?? 2;
  const currencyLocked = auth.data?.currencyLocked ?? true;

  const allAccounts = accountsQ.data ?? boot.data?.accounts;
  const openAccounts = useMemo(() => (allAccounts ?? []).filter(a => !a.archived), [allAccounts]);
  const archivedAccounts = useMemo(() => (allAccounts ?? []).filter(a => a.archived), [allAccounts]);
  const accountNames = useMemo(() => new Map(openAccounts.map(a => [a.id, a.name])), [openAccounts]);

  const existingCategories = useMemo<ExistingCategoryOption[]>(() => {
    const groups = new Map((boot.data?.categoryGroups ?? []).map(g => [g.id, g]));
    const cardCategoryIds = new Set(
      (boot.data?.budget.groups ?? []).flatMap(g => g.categories.filter(c => c.isCreditCardPayment).map(c => c.categoryId)),
    );
    return (boot.data?.categories ?? [])
      .filter(cat => {
        if (cardCategoryIds.has(cat.id)) return false;
        const group = groups.get(cat.groupId);
        return !isCardPaymentGroup(group?.name);
      })
      .map(cat => {
        const group = groups.get(cat.groupId);
        return {
          id: cat.id,
          name: cat.name,
          groupName: group?.name ?? "Other",
          isIncome: !!group?.isIncome,
        };
      });
  }, [boot.data?.categories, boot.data?.categoryGroups, boot.data?.budget.groups]);

  const { mapping: columnMapping, duplicateError: duplicateColumnError } = useMemo(
    () => buildColumnMapping(columns),
    [columns],
  );

  // Sync account drafts when sourceAccounts change.
  const sourceAccounts = preview?.sourceAccounts ?? [];
  useEffect(() => {
    if (sourceAccounts.length === 0) return;
    setAccountDrafts(prev => {
      let changed = false;
      const next = { ...prev };
      for (const name of sourceAccounts) {
        if (next[name]) continue;
        changed = true;
        const match = openAccounts.find(a => normalizeName(a.name) === normalizeName(name));
        if (match) {
          next[name] = {
            action: "add",
            kind: match.kind,
            openingText: "",
            accountId: match.id,
            balance: undefined,
          };
        } else {
          next[name] = {
            action: "new",
            kind: guessKind(name),
            openingText: "",
            accountId: openAccounts[0]?.id ?? "",
          };
        }
      }
      return changed ? next : prev;
    });
  }, [sourceAccounts, openAccounts]);

  /** The ledger's categories that a category of the file could mean. Its group decides, if the file has groups. */
  const matchesFor = useCallback((name: string) => {
    const file = preview?.categoryGroups[name];
    const sameName = existingCategories.filter(c => normalizeName(c.name) === normalizeName(file?.name ?? name));
    if (!file) return sameName;
    const sameGroup = sameName.filter(c => normalizeName(c.groupName) === normalizeName(file.group));
    if (sameGroup.length > 0) return sameGroup;
    const twice = Object.values(preview!.categoryGroups).filter(other => normalizeName(other.name) === normalizeName(file.name)).length > 1;
    return twice ? [] : sameName;
  }, [existingCategories, preview]);

  // Sync default category decisions when sourceCategories or existingCategories update.
  const sourceCategories = preview?.sourceCategories ?? [];
  const incomeCategories = preview?.incomeCategories;
  useEffect(() => {
    if (sourceCategories.length === 0) return;
    setCategoryDecisions(prev => {
      let changed = false;
      const next = { ...prev };
      for (const name of sourceCategories) {
        if (next[name]) continue;
        changed = true;
        const matches = matchesFor(name);
        if (matches.length === 1) {
          next[name] = { mode: "existing", categoryId: matches[0]!.id };
        } else if (matches.length > 1) {
          next[name] = { mode: "undecided" };
        } else if (incomeCategories?.includes(name)) {
          next[name] = { mode: "new_income" };
        } else if (inflowOnlyCategories.has(name)) {
          next[name] = { mode: "undecided" };
        } else {
          next[name] = { mode: "new_expense" };
        }
      }
      return changed ? next : prev;
    });
  }, [sourceCategories, incomeCategories, matchesFor, inflowOnlyCategories]);

  // A new category with money in and out needs an answer, so it starts with the likelier one instead of the default.
  const mixedCategories = useMemo(() => new Map(preview?.mixedCategories.map(c => [c.name, c])), [preview?.mixedCategories]);
  const categoryDecisions = useMemo(() => Object.fromEntries(Object.entries(savedDecisions).map(([name, decision]): [string, CategoryDecision] => {
    const mixed = mixedCategories.get(name);
    if (!mixed || decision.mode !== "new_expense") return [name, decision];
    return [name, { mode: mixed.income === null ? "undecided" : mixed.income ? "new_income" : "new_refund" }];
  })), [savedDecisions, mixedCategories]);

  /** The file's own categories, for money in that has none. One that goes into the ledger's carries that ID. */
  const fileCategories = useMemo<FileCategoryOption[]>(() => sourceCategories.flatMap(key => {
    const decision = categoryDecisions[key];
    if (!decision || decision.mode === "undecided") return [];
    const name = preview?.categoryGroups[key]?.name ?? key;
    if (decision.mode !== "existing") return [{ key, name, isIncome: decision.mode === "new_income" }];
    const target = existingCategories.find(cat => cat.id === decision.categoryId);
    return target ? [{ key, name, isIncome: target.isIncome, categoryId: target.id }] : [];
  }), [sourceCategories, categoryDecisions, existingCategories, preview?.categoryGroups]);

  // A category of the file can change after it was chosen here. One that is no longer of the right kind has to be chosen again.
  const inflowDecisions = useMemo(() => Object.fromEntries(Object.entries(savedInflows).map(([row, decision]): [string, InflowDecision] => {
    if (decision.categoryMode !== "file") return [row, decision];
    const chosen = fileCategories.find(cat => cat.key === decision.fileCategory && cat.isIncome === (decision.kind === "income"));
    if (chosen && !chosen.categoryId) return [row, decision];
    return [row, { ...decision, categoryMode: "existing", categoryId: chosen?.categoryId ?? "" }];
  })), [savedInflows, fileCategories]);

  // Upgrade a newly-discovered inflow-only category from default new_expense to undecided if the user hasn't picked yet.
  useEffect(() => {
    if (!preview) return;
    const inflowCats = new Map<string, number>();
    for (const r of preview.refused) {
      if (r.code === "inflow_category_kind" && r.entry?.category && !mixedCategories.has(r.entry.category)) {
        inflowCats.set(r.entry.category, (inflowCats.get(r.entry.category) ?? 0) + 1);
      }
    }
    if (inflowCats.size > 0) {
      setInflowOnlyCategories(prev => {
        const next = new Map(prev);
        for (const [name, count] of inflowCats) next.set(name, count);
        return next;
      });
      setCategoryDecisions(prev => {
        let changed = false;
        const next = { ...prev };
        for (const name of inflowCats.keys()) {
          if (!next[name] || next[name]!.mode === "new_expense") {
            next[name] = { mode: "undecided" };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }

    const newInflows = preview.refused.filter(r => r.code === "inflow_needs_category" && r.entry);
    if (newInflows.length > 0) {
      setInflowEntries(prev => {
        let changed = false;
        const next = new Map(prev);
        for (const r of newInflows) {
          if (!next.has(r.row)) { next.set(r.row, r.entry!); changed = true; }
        }
        return changed ? next : prev;
      });
    }

    const newTransfers = preview.refused.filter(r => r.code === "possible_transfer" && r.entry);
    if (newTransfers.length > 0) {
      setTransferEntries(prev => {
        let changed = false;
        const next = new Map(prev);
        for (const r of newTransfers) {
          if (!next.has(r.row)) { next.set(r.row, r.entry!); changed = true; }
        }
        return changed ? next : prev;
      });
    }

    const newBad = preview.refused.filter(r => r.code === "bad_row");
    if (newBad.length > 0) {
      setBadRows(prev => {
        let changed = false;
        const next = new Map(prev);
        for (const r of newBad) {
          if (next.get(r.row)?.reason !== r.reason) { next.set(r.row, r); changed = true; }
        }
        return changed ? next : prev;
      });
    }

    if (preview.likelyDuplicates.rows.length > 0) {
      setDuplicateRows(prev => {
        let changed = false;
        const next = new Map(prev);
        for (const row of preview.likelyDuplicates.rows) {
          if (!next.has(row.row)) { next.set(row.row, row); changed = true; }
        }
        return changed ? next : prev;
      });
    }

    if (preview.deleted.length > 0) {
      setDeletedRows(prev => {
        let changed = false;
        const next = new Map(prev);
        for (const row of preview.deleted) {
          if (!next.has(row.row)) { next.set(row.row, row); changed = true; }
        }
        return changed ? next : prev;
      });
    }
  }, [preview, mixedCategories]);

  const duplicateTargetIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const name of sourceAccounts) {
      const draft = accountDrafts[name];
      if (draft?.action === "add" && draft.accountId) {
        counts.set(draft.accountId, (counts.get(draft.accountId) ?? 0) + 1);
      }
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([id]) => id));
  }, [sourceAccounts, accountDrafts]);

  /** New accounts whose starting balance is a row of the file, so nobody types one as well. */
  const startsInFile = useMemo(() => new Set(useStarting ? (preview?.accounts ?? []).filter(a => a.startingCents).map(a => a.name) : []), [preview?.accounts, useStarting]);

  const buildChoicesPayload = useCallback((): ImportChoicesPayload | null => {
    if (!isBudget && !format.dateOrder && columnMapping) return null;
    const accountsPayload: AccountChoicePayload[] = [];
    for (const name of sourceAccounts) {
      const draft = accountDrafts[name];
      if (!draft) continue;
      if (draft.action === "skip") {
        accountsPayload.push({ name, action: "skip" });
      } else if (draft.action === "new") {
        if (isBudget) {
          accountsPayload.push({ name, action: "new", kind: draft.kind });
          continue;
        }
        const opening = parseOpeningBalance(startsInFile.has(name) ? "" : draft.openingText);
        if (opening.cents === null) continue;
        accountsPayload.push({ name, action: "new", kind: draft.kind, openingBalanceCents: opening.cents });
      } else if (draft.action === "add" && draft.accountId && !duplicateTargetIds.has(draft.accountId)) {
        accountsPayload.push({
          name,
          action: "add",
          accountId: draft.accountId,
          ...(draft.balance ? { balance: draft.balance } : {}),
        });
      }
    }

    const categories: CategoryChoicePayload[] = [];
    for (const name of sourceCategories) {
      const dec = categoryDecisions[name];
      if (!dec || dec.mode === "undecided") continue;
      if (dec.mode === "existing") categories.push({ name, categoryId: dec.categoryId });
      else if (dec.mode === "new_income") categories.push({ name, income: true });
      else if (dec.mode === "new_refund") categories.push({ name, income: false });
    }

    const inflowsPayload: InflowChoicePayload[] = [];
    for (const [rowKey, dec] of Object.entries(inflowDecisions)) {
      const rowNum = Number(rowKey);
      if (!inflowComplete(dec) || !dec.kind) continue;
      // Typing the name of a category that exists, here or in the file, means that category, not a second one.
      const typed = (cat: { name: string; isIncome: boolean }) =>
        cat.isIncome === (dec.kind === "income") && normalizeName(cat.name) === normalizeName(dec.newCategoryName);
      const inFile = dec.categoryMode === "new" ? fileCategories.find(typed) : undefined;
      const categoryId = dec.categoryMode === "existing" ? dec.categoryId
        : dec.categoryMode === "new" ? existingCategories.find(typed)?.id ?? inFile?.categoryId : undefined;
      const category = dec.categoryMode === "file" ? dec.fileCategory! : inFile?.key ?? dec.newCategoryName.trim();
      inflowsPayload.push({ row: rowNum, kind: dec.kind, ...(categoryId ? { categoryId } : { category }) });
    }

    const decisions = {
      accounts: accountsPayload,
      categories,
      inflows: inflowsPayload,
      keepDuplicates,
      restoreDeleted,
      pairs,
      ordinary,
      leaveOut,
    };
    if (isBudget) return { currency: currencyCode, ...decisions };
    return {
      csv: {
        encoding: format.encoding,
        delimiter: format.delimiter,
        headerRow: format.headerRow,
        ...(columnMapping ? { columns: columnMapping } : {}),
        dateOrder: format.dateOrder ?? "YMD",
        decimal: format.decimal,
        grouping: format.grouping,
        flipSign: format.flipSign,
        currency: currencyCode,
      },
      startingBalances: useStarting,
      ...decisions,
    };
  }, [
    isBudget,
    useStarting,
    startsInFile,
    format,
    columnMapping,
    currencyCode,
    sourceAccounts,
    accountDrafts,
    duplicateTargetIds,
    sourceCategories,
    categoryDecisions,
    inflowDecisions,
    existingCategories,
    fileCategories,
    keepDuplicates,
    restoreDeleted,
    pairs,
    ordinary,
    leaveOut,
  ]);

  const choicesKey = useMemo(() => {
    const payload = buildChoicesPayload();
    return payload ? JSON.stringify(payload) : null;
  }, [buildChoicesPayload]);

  const route = isBudget ? "/api/v1/auth/import/actual" : "/api/v1/auth/import";
  const runPreview = useCallback(async (currentFile: File, choices: string) => {
    previewAbort.current?.abort();
    const controller = new AbortController();
    previewAbort.current = controller;
    setPreviewBusy(true);
    setPreviewError(null);
    try {
      const body = new FormData();
      body.set("file", currentFile);
      body.set("choices", choices);
      const report = await api.postForm<ImportPreviewReport>(`${route}/preview`, body, controller.signal);
      if (controller.signal.aborted) return null;
      setPreview(report);
      setPreviewedKey(choices);
      return report;
    } catch (err) {
      if (controller.signal.aborted) return null;
      setPreviewError(describeImportError(err, "preview", currencyCode));
      return null;
    } finally {
      if (previewAbort.current === controller) setPreviewBusy(false);
    }
  }, [currencyCode, route]);

  // Automatically preview whenever file or choices change (and date order is settled).
  useEffect(() => {
    if (!file || fileError || !choicesKey || step === "done") return;
    // Each preview sends the whole file, so wait for a pause in typing.
    const timer = window.setTimeout(() => void runPreview(file, choicesKey), 300);
    return () => {
      window.clearTimeout(timer);
      // An answer for the choices before would bring back rows that no longer apply.
      previewAbort.current?.abort();
    };
  }, [file, fileError, choicesKey, previewVersion, runPreview, step]);

  const resetRowDecisions = () => {
    setInflowEntries(new Map());
    setInflowDecisions({});
    setTransferEntries(new Map());
    setPairs([]);
    setOrdinary([]);
    setDuplicateRows(new Map());
    setKeepDuplicates([]);
    setDeletedRows(new Map());
    setRestoreDeleted([]);
  };

  const resetDecisionState = () => {
    resetRowDecisions();
    setAccountDrafts({});
    setCategoryDecisions({});
    setInflowOnlyCategories(new Map());
    setBadRows(new Map());
    setLeaveOut([]);
    setImportError(null);
    setStaleNotice(null);
  };

  const handleFile = async (picked: File) => {
    resetDecisionState();
    setUseStarting(true);
    setSavedResult(null);
    setSavedAccounts([]);
    setUndone(false);
    setUndoError(null);
    setPreview(null);
    setPreviewError(null);
    setStep(1);
    if (picked.size > MAX_UPLOAD_BYTES) {
      setFile(picked);
      setBytes(null);
      setHeaders([]);
      setFileError("This file is over 16 MB. Split it into smaller files and import them one at a time.");
      return;
    }
    const buf = new Uint8Array(await picked.arrayBuffer());
    const budget = isZip(buf);
    setIsBudget(budget);
    setFromYnab(false);
    if (budget) {
      setFileError(null);
      setFile(picked);
      setBytes(null);
      setHeaders([]);
      return;
    }
    const detected = detectCsv(buf, picked.name, minorDigits);
    setFileError(null);
    setFile(picked);
    setBytes(buf);
    setHeaders(detected.headers);
    setFromYnab(detected.fromYnab);
    setColumns(detected.columns);
    setFormat({
      encoding: detected.encoding,
      delimiter: detected.delimiter,
      headerRow: detected.headerRow,
      dateOrder: detected.dateOrder,
      dateOrderAmbiguous: detected.dateOrderAmbiguous,
      ambiguousDateSample: detected.ambiguousDateSample,
      decimal: detected.decimal,
      grouping: detected.grouping,
      flipSign: false,
    });
  };

  const handleFormatChange = (patch: Partial<FileFormatState>) => {
    const structural =
      (patch.encoding !== undefined && patch.encoding !== format.encoding) ||
      (patch.delimiter !== undefined && patch.delimiter !== format.delimiter) ||
      (patch.headerRow !== undefined && patch.headerRow !== format.headerRow);
    resetDecisionState();
    if (structural && bytes && file) {
      const nextEncoding = patch.encoding ?? format.encoding;
      const nextDelimiter = patch.delimiter ?? format.delimiter;
      const nextHeaderRow = patch.headerRow ?? format.headerRow;
      const detected = redetectFromSettings(bytes, nextEncoding, nextDelimiter, nextHeaderRow, file.name, minorDigits);
      setHeaders(detected.headers);
      setFromYnab(detected.fromYnab);
      setColumns(detected.columns);
      setFormat({
        encoding: nextEncoding,
        delimiter: nextDelimiter,
        headerRow: nextHeaderRow,
        dateOrder: detected.dateOrder,
        dateOrderAmbiguous: detected.dateOrderAmbiguous,
        ambiguousDateSample: detected.ambiguousDateSample,
        decimal: detected.decimal,
        grouping: detected.grouping,
        flipSign: format.flipSign,
      });
    } else {
      setFormat(prev => ({ ...prev, ...patch }));
    }
  };

  const handleColumnsChange = (next: DetectedColumns) => {
    resetDecisionState();
    setColumns(next);
    const dates = next.date !== columns.date;
    const amounts = next.amount !== columns.amount || next.out !== columns.out || next.in !== columns.in;
    if (!bytes || !file || (!dates && !amounts)) return;
    const { dateOrder, dateOrderAmbiguous, ambiguousDateSample, decimal, grouping } =
      redetectFromSettings(bytes, format.encoding, format.delimiter, format.headerRow, file.name, minorDigits, next);
    setFormat(prev => ({ ...prev, ...(dates ? { dateOrder, dateOrderAmbiguous, ambiguousDateSample } : {}), ...(amounts ? { decimal, grouping } : {}) }));
  };

  const handleAccountChange = (name: string, next: AccountDraft) => {
    const old = accountDrafts[name];
    // Another destination means other duplicates, transfers and rows, so ask about them again.
    // So can the answer about today's balance, when it decides whether a starting balance is an entry.
    const { taken = [], kept = [] } = preview?.startingBalances ?? {};
    const starts = old?.balance !== next.balance && [...taken, ...kept].some(row => row.account === name);
    if (old && (old.action !== next.action || old.accountId !== next.accountId || starts)) resetRowDecisions();
    setAccountDrafts(prev => ({ ...prev, [name]: next }));
  };

  const handleBringBack = async (name: string, accountId: string) => {
    try {
      await updateAccount.mutateAsync({ id: accountId, archived: false });
      handleAccountChange(name, { ...accountDrafts[name]!, action: "add", accountId, balance: undefined });
    } catch (err) {
      toast.add({ title: err instanceof Error ? err.message : "Could not bring the account back. Try again.", type: "error" });
    }
  };

  const handleCurrencyChange = (nextCurrency: string) => {
    if (!auth.data) return;
    updateSettings.mutate(
      { salaryDay: auth.data.salaryDay, timezone: auth.data.timezone, currencyCode: nextCurrency },
      {
        onSuccess: () => toast.add({ title: `Currency set to ${nextCurrency}.`, type: "success" }),
        onError: err => toast.add({ title: err instanceof Error ? err.message : "Could not change currency.", type: "error" }),
      },
    );
  };

  const upToDate = choicesKey !== null && previewedKey === choicesKey && !previewError;
  const updating = previewBusy || (choicesKey !== null && !upToDate && !previewError);
  // The first step needs the file read with these settings. Its accounts and categories come later.
  const fileRead = choicesKey !== null && fileSettings(previewedKey) === fileSettings(choicesKey) && !previewError;
  const fatalRefused = preview?.refused.some(r => r.code === "unclosed_quote" || r.code === "bad_header" || r.code === "no_rows") ?? false;
  const canContinueStep1 = Boolean(
    file &&
    !fileError &&
    (isBudget || (columnMapping && !duplicateColumnError && format.dateOrder !== null)) &&
    preview &&
    !fatalRefused &&
    preview.sourceAccounts.length > 0 &&
    fileRead,
  );

  const importedBefore = (preview?.refused ?? []).some(r => r.code === "account_exists");
  const canContinueStep2 = Boolean(
    sourceAccounts.length > 0 &&
    duplicateTargetIds.size === 0 &&
    upToDate &&
    !importedBefore &&
    sourceAccounts.every(name => {
      const draft = accountDrafts[name];
      if (!draft) return false;
      if (draft.action === "skip") return true;
      if (draft.action === "new") return isBudget || startsInFile.has(name) || parseOpeningBalance(draft.openingText).cents !== null;
      return draft.accountId !== "" && (draft.balance === "keep" || draft.balance === "add");
    }),
  );

  const hasDecisions = Boolean(
    preview?.refused.length ||
    sourceCategories.length > 0 ||
    inflowEntries.size > 0 ||
    transferEntries.size > 0 ||
    badRows.size > 0 ||
    duplicateRows.size > 0 ||
    deletedRows.size > 0,
  );

  const hasUndecidedCategory = sourceCategories.some(name => (categoryDecisions[name]?.mode ?? "undecided") === "undecided");
  const canContinueStep3 = Boolean(
    upToDate &&
    preview &&
    !hasUndecidedCategory &&
    preview.refused.length === 0 &&
    preview.fingerprint !== null,
  );

  const handleImport = async () => {
    if (savingRef.current || !file || !choicesKey || !upToDate || !preview?.fingerprint) return;
    savingRef.current = true;
    setSaving(true);
    setImportError(null);
    setStaleNotice(null);
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("choices", choicesKey);
      body.set("fingerprint", preview.fingerprint);
      const saved = await api.postForm<ImportSavedResult>(route, body);
      setSavedResult(saved);
      setSavedAccounts(preview.accounts.map(a => ({ ...a, name: accountNames.get(a.id) ?? a.name })));
      setStep("done");
      void invalidateLedger(client);
      void client.invalidateQueries({ queryKey: ["access"] });
    } catch (err) {
      const described = describeImportError(err, "import", currencyCode);
      if (described.kind === "stale") {
        setStaleNotice(`${described.title} ${described.detail}`);
        const renewed = await runPreview(file, choicesKey);
        if (renewed && renewed.refused.length > 0) setStep(3);
      } else {
        setImportError(described);
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleCheckAgain = async () => {
    if (!file || !choicesKey) return;
    const renewed = await runPreview(file, choicesKey);
    if (!renewed) return;
    setImportError(null);
    const alreadyCount = renewed.alreadyImported;
    if (renewed.count === 0 && alreadyCount > 0) {
      setStaleNotice("Your import was saved. Everything in this file is in the ledger.");
    } else if (alreadyCount > 0) {
      setStaleNotice(`Checked again: ${alreadyCount.toLocaleString()} already imported, ${renewed.count.toLocaleString()} still to import.`);
    } else {
      setStaleNotice("Nothing from this file was saved. You can import it again.");
    }
  };

  const handleUndo = async () => {
    if (!savedResult?.changeId || undoing) return;
    setUndoing(true);
    setUndoError(null);
    try {
      await api.post("/api/v1/changes/undo", { id: savedResult.changeId });
      setUndone(true);
      void invalidateLedger(client);
      void client.invalidateQueries({ queryKey: ["access"] });
    } catch (err) {
      setUndoError(err);
    } finally {
      setUndoing(false);
    }
  };

  const handleReset = () => {
    resetDecisionState();
    setFile(null);
    setBytes(null);
    setIsBudget(false);
    setFileError(null);
    setHeaders([]);
    setColumns({ ...EMPTY_COLUMNS, fixedAccount: defaultAccountName("") });
    setFormat(EMPTY_FORMAT);
    setPreview(null);
    setPreviewError(null);
    setSavedResult(null);
    setSavedAccounts([]);
    setUndone(false);
    setUndoError(null);
    setStep(1);
  };

  if (auth.isPending) {
    return (
      <>
        <PageHeader title="Import" />
        <Skeleton role="status" aria-label="Loading import" className="h-48 w-full max-w-240" />
      </>
    );
  }

  if (auth.data?.demo) {
    return (
      <>
        <PageHeader title="Import" />
        <Card className="max-w-240">
          <CardContent className="flex flex-col items-start gap-3 pt-6">
            <p>Import is off in the demo.</p>
            <Link to="/settings#ledger" className={buttonVariants({ variant: "outline", size: "sm" })}>Back to Settings</Link>
          </CardContent>
        </Card>
      </>
    );
  }

  if (auth.data?.authenticated === false) {
    return (
      <>
        <PageHeader title="Import" />
        <Card className="max-w-240">
          <CardContent className="flex flex-col items-start gap-3 pt-6">
            <Alert variant="warning">
              <AlertTitle>Log in as the household owner to import.</AlertTitle>
              <AlertDescription>
                Login is turned off on this server, so the server refuses imports until you log in as the owner.
              </AlertDescription>
            </Alert>
            <Link to="/login" state={{ from: "/import" }} className={buttonVariants({ variant: "default", size: "sm" })}>
              Log in
            </Link>
          </CardContent>
        </Card>
      </>
    );
  }

  if (auth.data?.user?.role !== "owner") {
    return (
      <>
        <PageHeader title="Import" />
        <Card className="max-w-240">
          <CardContent className="flex flex-col items-start gap-3 pt-6">
            <p>Only the household owner can import.</p>
            <Link to="/overview" className={buttonVariants({ variant: "outline", size: "sm" })}>Back to Overview</Link>
          </CardContent>
        </Card>
      </>
    );
  }

  const dirty = file !== null && !savedResult;
  const visibleSteps = hasDecisions
    ? ([
        { id: 1 as const, label: "File" },
        { id: 2 as const, label: "Accounts" },
        { id: 3 as const, label: "Decisions" },
        { id: 4 as const, label: "Preview" },
      ])
    : ([
        { id: 1 as const, label: "File" },
        { id: 2 as const, label: "Accounts" },
        { id: 4 as const, label: "Preview" },
      ]);

  return (
    <>
      <LeaveGuard dirty={dirty} />
      <PageHeader
        title="Import"
        actions={<Link to="/settings#ledger" className={buttonVariants({ variant: "ghost", size: "sm" })}>Settings</Link>}
      />
      <div className="flex max-w-240 flex-col gap-4">
        {step !== "done" && (
          <nav aria-label="Import steps" className="flex flex-wrap items-center gap-2 text-sm">
            {visibleSteps.map((item, idx) => (
              <span key={item.id} className="inline-flex items-center gap-2">
                {idx > 0 && <span aria-hidden="true" className="text-muted-foreground">/</span>}
                <span
                  aria-current={step === item.id ? "step" : undefined}
                  className={step === item.id ? "font-semibold text-foreground" : "text-muted-foreground"}
                >
                  {idx + 1}. {item.label}
                </span>
              </span>
            ))}
          </nav>
        )}

        {step === 1 && (
          <StepFile
            headingRef={headingRef}
            file={file}
            fileError={fileError}
            isBudget={isBudget}
            onFile={picked => void handleFile(picked)}
            currencyCode={currencyCode}
            currencyLocked={currencyLocked}
            currencyBusy={updateSettings.isPending}
            onCurrencyChange={handleCurrencyChange}
            format={format}
            headers={headers}
            columns={columns}
            onFormatChange={handleFormatChange}
            onColumnsChange={handleColumnsChange}
            preview={preview}
            previewBusy={updating && !fileRead}
            previewError={previewError}
            onRetryPreview={() => setPreviewVersion(v => v + 1)}
            duplicateColumnError={duplicateColumnError}
            canContinue={canContinueStep1}
            onContinue={() => setStep(2)}
          />
        )}

        {step !== 1 && step !== "done" && previewError && (
          <Alert variant="destructive">
            <AlertTitle>{previewError.title}</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              {previewError.detail}
              <Button type="button" variant="outline" size="sm" onClick={() => setPreviewVersion(v => v + 1)}>Try again</Button>
            </AlertDescription>
          </Alert>
        )}

        {step === 2 && (
          <StepAccounts
            headingRef={headingRef}
            sourceAccounts={sourceAccounts}
            existingAccounts={openAccounts}
            archivedAccounts={archivedAccounts}
            onBringBack={(name, id) => void handleBringBack(name, id)}
            drafts={accountDrafts}
            onChange={handleAccountChange}
            useStarting={useStarting}
            onUseStarting={next => { resetRowDecisions(); setUseStarting(next); }}
            startsInFile={startsInFile}
            preview={preview}
            previewBusy={updating}
            duplicateTargetIds={duplicateTargetIds}
            onBack={() => setStep(1)}
            onContinue={() => setStep(hasDecisions ? 3 : 4)}
            canContinue={canContinueStep2}
          />
        )}

        {step === 3 && (
          <StepDecisions
            headingRef={headingRef}
            duplicatesRef={duplicatesRef}
            sourceCategories={sourceCategories}
            existingCategories={existingCategories}
            fileCategories={fileCategories}
            matchesFor={matchesFor}
            categoryDecisions={categoryDecisions}
            inflowOnlyCategories={inflowOnlyCategories}
            mixedCategories={mixedCategories}
            onCategoryChange={(name, next) => setCategoryDecisions(prev => ({ ...prev, [name]: next }))}
            inflowEntries={[...inflowEntries.values()]}
            inflowDecisions={inflowDecisions}
            onInflowsChange={updates => setInflowDecisions(prev => ({ ...prev, ...updates }))}
            transferEntries={[...transferEntries.values()]}
            pairs={pairs}
            ordinary={ordinary}
            onTransfersChange={(nextPairs, nextOrdinary) => {
              setPairs(nextPairs);
              setOrdinary(nextOrdinary);
            }}
            badRows={[...badRows.values()]}
            leaveOut={leaveOut}
            onLeaveOutChange={setLeaveOut}
            duplicateRows={[...duplicateRows.values()]}
            keepDuplicates={keepDuplicates}
            onKeepDuplicatesChange={setKeepDuplicates}
            deletedRows={[...deletedRows.values()]}
            restoreDeleted={restoreDeleted}
            onRestoreDeletedChange={setRestoreDeleted}
            preview={preview}
            previewBusy={updating}
            onBack={() => setStep(2)}
            onBackToFile={() => setStep(1)}
            onContinue={() => setStep(4)}
            canContinue={canContinueStep3}
          />
        )}

        {step === 4 && preview && (
          <StepPreview
            headingRef={headingRef}
            preview={preview}
            fromYnab={fromYnab}
            previewBusy={updating}
            canImport={upToDate && preview.fingerprint !== null}
            saving={saving}
            importError={importError}
            staleNotice={staleNotice}
            onBack={() => setStep(hasDecisions ? 3 : 2)}
            onReviewDuplicates={() => {
              setStep(3);
              window.setTimeout(() => duplicatesRef.current?.focus(), 0);
            }}
            onCheckAgain={() => void handleCheckAgain()}
            onImport={() => void handleImport()}
            accountNames={accountNames}
          />
        )}

        {step === "done" && savedResult && (
          <ImportDoneCard
            headingRef={headingRef}
            result={savedResult}
            accounts={savedAccounts}
            bootstrap={boot.data}
            undoing={undoing}
            undone={undone}
            undoError={undoError}
            onUndo={() => void handleUndo()}
            onReset={handleReset}
          />
        )}
      </div>
    </>
  );
}
