import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useAssignBudget, useMoveBudget } from "@/api/budget";
import { useUpdateTransaction, type TransactionUpdate } from "@/api/transactions";
import { useSession } from "@/hooks/useSession";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateLedger } from "@/api/invalidateLedger";
import { toast } from "@/components/ui/toast";

// Undo is a forward inverse mutation sent through the same validated hooks as a
// manual edit. An entry is consumed when sent: a failed response can follow a
// committed command, so a retry could apply it twice. In-session only, cleared
// on logout. No redo.

const MAX_ENTRIES = 25;

// `kind` picks the inverse in undo(); the payload is captured pre-mutation.
type UndoEntry =
  | {
      kind: "assign";
      categoryId: string;
      month: string;
      previousAssignedCents: number;
      label: string;
    }
  | {
      kind: "moveSwap";
      month: string;
      from: string;
      to: string;
      amountCents: number;
      label: string;
    }
  | {
      kind: "moveFromRta";
      month: string;
      to: string;
      previousToAssignedCents: number;
      label: string;
    }
  | {
      // One command over many assignments (Auto-Assign) is one undo.
      kind: "assignBatch";
      month: string;
      assignments: Array<{ categoryId: string; previousAssignedCents: number }>;
      label: string;
    }
  | {
      kind: "txnCategory";
      transactionId: string;
      previousCategoryId: string | null;
      label: string;
    }
  | {
      kind: "txnEdit";
      transactionId: string;
      previousPatch: TransactionUpdate;
      label: string;
    };

export interface TrackAssign {
  categoryId: string;
  month: string;
  previousAssignedCents: number;
  label: string;
}

export interface TrackMove {
  month: string;
  /** null = money came from Ready-to-Assign. */
  fromCategoryId: string | null;
  toCategoryId: string;
  amountCents: number;
  /** Only an RTA-sourced move needs this, but the call site always captures it. */
  previousToAssignedCents: number;
  label: string;
}

export interface TrackAssignBatch {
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

interface UndoState {
  canUndo: boolean;
  count: number;
  undo: () => void;
  trackAssign: (info: TrackAssign) => void;
  trackMove: (info: TrackMove) => void;
  trackAssignBatch: (info: TrackAssignBatch) => void;
  trackTxnCategory: (info: TrackTxnCategory) => void;
  trackTxnEdit: (info: TrackTxnEdit) => void;
}

const UndoContext = createContext<UndoState | null>(null);

export function UndoProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const client = useQueryClient();
  const sessionRef = useRef(session);

  // Owns the hooks so an inverse stays live after the authoring screen unmounts.
  const assign = useAssignBudget();
  const move = useMoveBudget();
  const update = useUpdateTransaction();

  const [entries, setEntries] = useState<UndoEntry[]>([]);
  const feedbackId = useRef<string | null>(null);

  // Authoritative stack, advanced synchronously so held Ctrl+Z auto-repeat cannot
  // pop an entry twice. `entries` only mirrors it for render.
  const entriesRef = useRef<UndoEntry[]>([]);
  // The pending request owns its completion only until the session changes.
  const inFlightRef = useRef<object | null>(null);
  const [pending, setPending] = useState(false);

  const fnsRef = useRef({
    assign: assign.mutateAsync,
    move: move.mutateAsync,
    update: update.mutateAsync,
  });
  useEffect(() => {
    fnsRef.current = {
      assign: assign.mutateAsync,
      move: move.mutateAsync,
      update: update.mutateAsync,
    };
  });

  const dismissFeedback = useCallback(() => {
    if (feedbackId.current) toast.close(feedbackId.current);
    feedbackId.current = null;
  }, []);

  const runInverse = useCallback(async (entry: UndoEntry, request: object): Promise<void> => {
    const fns = fnsRef.current;
    switch (entry.kind) {
      case "assign":
        await fns.assign({
          categoryId: entry.categoryId,
          month: entry.month,
          assignedCents: entry.previousAssignedCents,
        });
        return;
      case "moveSwap":
        await fns.move({
          month: entry.month,
          fromCategoryId: entry.to,
          toCategoryId: entry.from,
          amountCents: entry.amountCents,
        });
        return;
      case "moveFromRta":
        await fns.assign({
          categoryId: entry.to,
          month: entry.month,
          assignedCents: entry.previousToAssignedCents,
        });
        return;
      case "assignBatch":
        for (const item of entry.assignments) {
          if (inFlightRef.current !== request) return;
          await fns.assign({
            categoryId: item.categoryId,
            month: entry.month,
            assignedCents: item.previousAssignedCents,
          });
        }
        return;
      case "txnCategory":
        await fns.update({ id: entry.transactionId, patch: { categoryId: entry.previousCategoryId } });
        return;
      case "txnEdit":
        await fns.update({ id: entry.transactionId, patch: entry.previousPatch });
        return;
    }
  }, []);

  const undo = useCallback(async () => {
    const stack = entriesRef.current;
    if (session.kind !== "signedIn" || sessionRef.current !== session || stack.length === 0 || inFlightRef.current) return;
    const request = {};
    inFlightRef.current = request;
    setPending(true);
    const top = stack[0];
    entriesRef.current = stack.slice(1);
    setEntries(entriesRef.current);
    dismissFeedback();
    try {
      await runInverse(top, request);
      if (inFlightRef.current !== request) return;
      toast.add({ title: `Undid: ${top.label}`, type: "success" });
    } catch {
      if (inFlightRef.current !== request) return;
      toast.add({ title: "Undo failed. Check the transaction.", type: "error" });
      invalidateLedger(client);
    } finally {
      if (inFlightRef.current === request) {
        inFlightRef.current = null;
        setPending(false);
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
      if (e.key.toLowerCase() !== "z") return;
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
    setEntries([]);
    setPending(false);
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
      setEntries(entriesRef.current);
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
      canUndo: entries.length > 0 && !pending,
      count: entries.length,
      undo: () => void undo(),
      trackAssign: (info) =>
        push({
          kind: "assign",
          categoryId: info.categoryId,
          month: info.month,
          previousAssignedCents: info.previousAssignedCents,
          label: info.label,
        }),
      trackMove: (info) => {
        if (info.fromCategoryId === null) {
          push({
            kind: "moveFromRta",
            month: info.month,
            to: info.toCategoryId,
            previousToAssignedCents: info.previousToAssignedCents,
            label: info.label,
          });
        } else {
          push({
            kind: "moveSwap",
            month: info.month,
            from: info.fromCategoryId,
            to: info.toCategoryId,
            amountCents: info.amountCents,
            label: info.label,
          });
        }
      },
      trackAssignBatch: (info) => {
        if (info.assignments.length === 0) return;
        push({
          kind: "assignBatch",
          month: info.month,
          assignments: info.assignments.map(({ categoryId, previousAssignedCents }) => ({ categoryId, previousAssignedCents })),
          label: info.label,
        });
      },
      trackTxnCategory: (info) =>
        push({
          kind: "txnCategory",
          transactionId: info.transactionId,
          previousCategoryId: info.previousCategoryId,
          label: info.label,
        }),
      trackTxnEdit: (info) =>
        push({
          kind: "txnEdit",
          transactionId: info.transactionId,
          previousPatch: info.previousPatch,
          label: info.label,
        }),
    }),
    [entries.length, pending, undo, push],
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
