import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

import { useAssignBudget } from "@/api/budget";
import { type ApplyInput, useApplyPlan } from "@/api/planning";
import { useUpdateTransaction, type TransactionUpdate } from "@/api/transactions";
import { useSession } from "@/hooks/useSession";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateLedger } from "@/api/ledger";
import { toast } from "@/components/ui/toast";

const MAX_ENTRIES = 25;

export interface TrackAssign {
  categoryId: string;
  month: string;
  previousAssignedCents: number;
  label: string;
}

export interface TrackAssignBatch {
  undo?: ApplyInput;
  month: string;
  assignments: Array<{ categoryId: string; previousAssignedCents: number }>;
  label: string;
}

export interface TrackTxnCategory {
  transactionId: string;
  previousCategoryId: string | null;
  label: string;
}

export interface TrackTxnEdit {
  transactionId: string;
  previousPatch: TransactionUpdate;
  label: string;
}

type UndoEntry =
  | ({ kind: "assign" } & TrackAssign)
  | { kind: "plan"; undo: ApplyInput; label: string }
  | ({ kind: "assignBatch" } & Omit<TrackAssignBatch, "undo">)
  | ({ kind: "txnCategory" } & TrackTxnCategory)
  | ({ kind: "txnEdit" } & TrackTxnEdit);

interface UndoState {
  trackAssign: (info: TrackAssign) => void;
  trackPlan: (info: { undo: ApplyInput; label: string }) => void;
  trackAssignBatch: (info: TrackAssignBatch) => void;
  trackTxnCategory: (info: TrackTxnCategory) => void;
  trackTxnEdit: (info: TrackTxnEdit) => void;
}

const UndoContext = createContext<UndoState | null>(null);

export function UndoProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const client = useQueryClient();
  const sessionRef = useRef(session);

  const { mutateAsync: assign } = useAssignBudget();
  const { mutateAsync: plan } = useApplyPlan();
  const { mutateAsync: update } = useUpdateTransaction();

  const feedbackId = useRef<string | null>(null);

  // Keep the entry until the server acknowledges its inverse.
  const entriesRef = useRef<UndoEntry[]>([]);
  const inFlightRef = useRef<object | null>(null);

  const dismissFeedback = useCallback(() => {
    if (feedbackId.current) toast.close(feedbackId.current);
    feedbackId.current = null;
  }, []);

  const runInverse = useCallback(async (entry: UndoEntry, request: object): Promise<void> => {
    switch (entry.kind) {
      case "assign":
        await assign({
          categoryId: entry.categoryId,
          month: entry.month,
          assignedCents: entry.previousAssignedCents,
        });
        return;
      case "plan":
        await plan(entry.undo);
        return;
      case "assignBatch":
        while (entry.assignments.length) {
          const item = entry.assignments[0];
          if (inFlightRef.current !== request) return;
          await assign({
            categoryId: item.categoryId,
            month: entry.month,
            assignedCents: item.previousAssignedCents,
          });
          entry.assignments.shift();
        }
        return;
      case "txnCategory":
        await update({ id: entry.transactionId, patch: { categoryId: entry.previousCategoryId } });
        return;
      case "txnEdit":
        await update({ id: entry.transactionId, patch: entry.previousPatch });
        return;
    }
  }, [assign, plan, update]);

  const undo = useCallback(async () => {
    const stack = entriesRef.current;
    if (session.kind !== "signedIn" || sessionRef.current !== session || stack.length === 0 || inFlightRef.current) return;
    const request = {};
    inFlightRef.current = request;
    const top = stack[0];
    dismissFeedback();
    try {
      await runInverse(top, request);
      if (inFlightRef.current !== request) return;
      entriesRef.current = entriesRef.current.filter(entry => entry !== top);
      toast.add({ title: `Undid: ${top.label}`, type: "success" });
    } catch {
      if (inFlightRef.current !== request) return;
      toast.add({ title: top.kind === "txnEdit" || top.kind === "txnCategory" ? "Undo failed. Check the transaction before retrying." : "Could not undo. Check your current plan before retrying.", type: "error" });
      void invalidateLedger(client);
    } finally {
      if (inFlightRef.current === request) {
        inFlightRef.current = null;
      }
    }
  }, [client, dismissFeedback, runInverse, session]);

  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  }, [undo]);

  // Skipped in text fields so native undo runs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.repeat || e.key.toLowerCase() !== "z") return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (entriesRef.current.length === 0) return;
      e.preventDefault();
      void undoRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useLayoutEffect(() => {
    sessionRef.current = session;
    inFlightRef.current = null;
    entriesRef.current = [];
    dismissFeedback();
  }, [dismissFeedback, session]);

  useEffect(() => {
    return () => {
      inFlightRef.current = null;
      dismissFeedback();
    };
  }, [dismissFeedback]);

  const push = useCallback(
    (entry: UndoEntry) => {
      if (session.kind !== "signedIn" || sessionRef.current !== session) return;
      entriesRef.current = [entry, ...entriesRef.current].slice(0, MAX_ENTRIES);
      dismissFeedback();
      feedbackId.current = toast.add({
        title: entry.label,
        type: "success",
        timeout: 6000,
        actionProps: { children: "Undo", onClick: () => void undoRef.current() },
      });
    },
    [dismissFeedback, session],
  );

  const value = useMemo<UndoState>(
    () => ({
      trackAssign: (info) => push({ kind: "assign", ...info }),
      trackPlan: (info) => push({ kind: "plan", ...info }),
      trackAssignBatch: (info) => {
        if (info.assignments.length === 0) return;
        if (info.undo) return push({ kind: "plan", undo: info.undo, label: info.label });
        push({
          kind: "assignBatch",
          month: info.month,
          assignments: [...info.assignments],
          label: info.label,
        });
      },
      trackTxnCategory: (info) => push({ kind: "txnCategory", ...info }),
      trackTxnEdit: (info) => push({ kind: "txnEdit", ...info }),
    }),
    [push],
  );

  return (
    <UndoContext.Provider value={value}>
      {children}
    </UndoContext.Provider>
  );
}

export function useUndo(): UndoState {
  const ctx = useContext(UndoContext);
  if (!ctx) throw new Error("useUndo must be used within UndoProvider");
  return ctx;
}
