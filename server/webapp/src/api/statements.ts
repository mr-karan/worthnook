import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

import { invalidateLedger } from "./invalidateLedger";

/** One line as the server read it; sent back unchanged to `/import/confirm`. */
export interface StatementLine {
  lineId: string;
  importedId: string;
  date: string;
  amountCents: number;
  payee: string | null;
  notes: string | null;
}

export type StatementCategorySource = "rule" | "learned" | "dictionary" | "history" | "model" | "none";

/** The server's verdict on a read row. Only `new` and `card_payment` are bookable. */
export type ReadRowStatus = "new" | "card_payment" | "recorded" | "possible_duplicate";

export interface ReadStatementRow {
  status: ReadRowStatus;
  line: StatementLine;
  source: number;
  description: string;
  balanceCents: number | null;
  reference: string | null;
  /** False when no extracted text confirms the row: a person checks it first. */
  verified: boolean;
  categoryId: string | null;
  categorySource: StatementCategorySource;
  /** The ledger rows a recorded row is, or a possible duplicate may be. */
  transactionIds: string[];
  bookable: boolean;
  selectedByDefault: boolean;
}

/** A line the server would not turn into a row. `refusal` says why, for a person. */
export interface RefusedStatementRow {
  status: "refused";
  source: number;
  description: string;
  reason: string;
  refusal: string;
  bookable: false;
  selectedByDefault: false;
}

export type StatementRow = ReadStatementRow | RefusedStatementRow;

export interface StatementUpload {
  accountId: string;
  currency: string;
  /** text: rows grounded against extracted text. images: rows read from a scan, all unverified. */
  source: "text" | "images";
  /** Every line the model read, in file order. */
  rows: StatementRow[];
  balanceCheck: {
    openingBalanceCents: number | null;
    closingBalanceCents: number | null;
    netCents: number;
    status: "agrees" | "differs" | "unknown";
    differenceCents: number;
  };
}

export function isReadRow(row: StatementRow): row is ReadStatementRow {
  return row.status !== "refused";
}

export function isRefusedRow(row: StatementRow): row is RefusedStatementRow {
  return row.status === "refused";
}

export interface StatementConfirmResult {
  created: number;
  enriched: number;
  skipped: number;
  createdIds: string[];
  /** Which line booked which row. */
  createdRows: Array<{ lineId: string; transactionId: string; categoryId: string | null }>;
}

export interface UploadStatementVars {
  accountId: string;
  file: File;
  password?: string;
}

/** Read-only on the server: the file is read for this request and not kept. */
export function useUploadStatement() {
  return useMutation({
    mutationFn: ({ accountId, file, password }: UploadStatementVars) => {
      const form = new FormData();
      form.set("accountId", accountId);
      form.set("file", file);
      if (password) form.set("password", password);
      return api.upload<StatementUpload>("/api/v1/import/statements", form);
    },
  });
}

export interface ConfirmStatementVars {
  accountId: string;
  lines: (StatementLine & { categoryId?: string | null })[];
  selectedMissingLineIds: string[];
}

export function useConfirmStatement() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: ConfirmStatementVars) => api.post<StatementConfirmResult>("/api/v1/import/confirm", vars),
    onSuccess: () => invalidateLedger(client),
  });
}
