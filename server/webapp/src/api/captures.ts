import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Transaction } from "@/lib/types";
import { invalidateLedger } from "./invalidateLedger";

/** What the model read from a bank message. The server books from it when it names one account. */
export interface CaptureDraft {
  /** Unsigned minor units; isIncome gives the direction. */
  amountCents: number;
  isIncome: boolean;
  date: string;
  accountId: string | null;
  payee: string | null;
  categoryId: string | null;
}

export interface Capture {
  id: string;
  sender: string;
  /** The raw bank message. Untrusted text. */
  body: string;
  receivedAt: number;
  status: "pending" | "unreadable" | "linked" | "confirmed";
  draft: CaptureDraft | null;
  /** One sentence on why the server could not book it. */
  parseError: string | null;
  transactionId: string | null;
  updatedAt: number;
}

export interface CaptureFields {
  accountId: string;
  amountCents: number;
  date: string;
  payeeName?: string;
  categoryId?: string;
  notes?: string;
}

/** The server's page bound; a longer list says "at least" this many. */
const UNREAD_LIMIT = 200;

/** Bank messages the server could not book: GET /captures with its default filter. */
export function useUnreadCaptures(enabled: boolean) {
  return useQuery({
    queryKey: ["captures", "unread"],
    enabled,
    queryFn: () => api.get<{ captures: Capture[]; nextCursor: string | null }>(`/api/v1/captures?limit=${UNREAD_LIMIT}`),
  });
}

export function useConfirmCapture() {
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: ({ id, fields }: { id: string; fields: CaptureFields }) =>
      api.post<{ capture: Capture; transaction: Transaction }>(`/api/v1/captures/${encodeURIComponent(id)}/confirm`, fields),
    onSettled: () => {
      invalidateLedger(client);
      void client.invalidateQueries({ queryKey: ["captures"] });
    },
  });
}

/** "Not spending": the server deletes the message. */
export function useDismissCapture() {
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: (id: string) => api.post(`/api/v1/captures/${encodeURIComponent(id)}/dismiss`, {}),
    onSettled: () => void client.invalidateQueries({ queryKey: ["captures"] }),
  });
}
