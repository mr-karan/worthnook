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
import { bootstrapQuery, invalidateLedger } from "@/api/ledger";
import { api, ApiError } from "@/lib/api";
import { ReconciledConfirm } from "@/components/ReconciledConfirm";
import { toast } from "@/components/ui/toast";
import { focusPage } from "@/lib/keepFocus";
import { parseUndoRefusal, UndoRefusalLinks } from "./UndoRefusal";

const MAX_ENTRIES = 25;

export interface TrackAssign {
  categoryId: string;
  month: string;
  previousAssignedCents: number;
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

/** One saved change the server can take back by its ID. */
export interface TrackChange {
  changeId: number;
  label: string;
  /** What the message says, when it is more than the label. */
  title?: string;
}

type UndoEntry =
  | ({ kind: "assign" } & TrackAssign)
  | { kind: "plan"; undo: ApplyInput; label: string }
  | ({ kind: "txnCategory" } & TrackTxnCategory)
  | ({ kind: "txnEdit" } & TrackTxnEdit)
  | ({ kind: "change" } & TrackChange);

interface UndoState {
  trackAssign: (info: TrackAssign) => void;
  trackPlan: (info: { undo: ApplyInput; label: string }) => void;
  trackTxnCategory: (info: TrackTxnCategory) => void;
  trackTxnEdit: (info: TrackTxnEdit) => void;
  /** Returns the message's ID, so more can be added to it. */
  trackChange: (info: TrackChange) => string | null;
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

  const runInverse = useCallback(async (entry: UndoEntry): Promise<void> => {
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
      case "txnCategory":
        await update({ id: entry.transactionId, patch: { categoryId: entry.previousCategoryId } });
        return;
      case "txnEdit":
        await update({ id: entry.transactionId, patch: entry.previousPatch });
        return;
      case "change":
        await api.post("/api/v1/changes/undo", { id: entry.changeId });
        void invalidateLedger(client);
        return;
    }
  }, [assign, client, plan, update]);

  const undo = useCallback(async () => {
    const stack = entriesRef.current;
    if (session.kind !== "signedIn" || sessionRef.current !== session || stack.length === 0 || inFlightRef.current) return;
    const request = {};
    inFlightRef.current = request;
    const top = stack[0];
    // The button in the message is about to go.
    if (document.activeElement?.closest('[data-slot="toast"]')) focusPage();
    dismissFeedback();
    try {
      await runInverse(top);
      if (inFlightRef.current !== request) return;
      entriesRef.current = entriesRef.current.filter(entry => entry !== top);
      toast.add({ title: `Undid: ${top.label}`, type: "success" });
    } catch (error) {
      if (inFlightRef.current !== request) return;
      const refusal = top.kind === "change" ? parseUndoRefusal(error, client.getQueryData(bootstrapQuery.queryKey)) : null;
      if (refusal) {
        toast.add({
          title: refusal.summary,
          description: <UndoRefusalLinks refusal={refusal} inRouter={false} max={4} />,
          type: "error",
          timeout: 10_000,
        });
      } else {
        toast.add({ title: top.kind === "change" && error instanceof ApiError ? error.message : top.kind === "txnEdit" || top.kind === "txnCategory" ? "Undo failed. Check the transaction before retrying." : "Could not undo. Check your current plan before retrying.", type: "error" });
      }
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
      if (session.kind !== "signedIn" || sessionRef.current !== session) return null;
      entriesRef.current = [entry, ...entriesRef.current].slice(0, MAX_ENTRIES);
      dismissFeedback();
      feedbackId.current = toast.add({
        title: entry.kind === "change" ? entry.title ?? entry.label : entry.label,
        type: "success",
        timeout: 10_000,
        actionProps: { children: "Undo", onClick: () => void undoRef.current() },
      });
      return feedbackId.current;
    },
    [dismissFeedback, session],
  );

  const value = useMemo<UndoState>(
    () => ({
      trackAssign: (info) => push({ kind: "assign", ...info }),
      trackPlan: (info) => push({ kind: "plan", ...info }),
      trackTxnCategory: (info) => push({ kind: "txnCategory", ...info }),
      trackTxnEdit: (info) => push({ kind: "txnEdit", ...info }),
      trackChange: (info) => push({ kind: "change", ...info }),
    }),
    [push],
  );

  return (
    <UndoContext.Provider value={value}>
      {children}
      <ReconciledConfirm />
    </UndoContext.Provider>
  );
}

export function useUndo(): UndoState {
  const ctx = useContext(UndoContext);
  if (!ctx) throw new Error("useUndo must be used within UndoProvider");
  return ctx;
}
