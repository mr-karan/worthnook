import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

// Mirrors the server `recurrences` table. Money is integer minor units;
// dates are YYYY-MM-DD text. The server projects future dates from cadence
// (`GET /api/v1/reports/recurring`); the client never does.
export interface Recurrence {
  id: string;
  accountId: string;
  categoryId: string | null;
  payeeName: string | null;
  amountCents: number;
  notes: string | null;
  cadence: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  nextDate: string;
  anchorDay: number | null;
  createdAt: number;
  updatedAt: number;
}

interface RecurrencesResponse {
  recurrences: Recurrence[];
}

/** The body of `POST /api/v1/recurrences`. `nextDate` is what the person
 *  picks; the server never advances it and the client never computes one. */
export interface RecurrenceInput {
  accountId: string;
  categoryId: string | null;
  payeeName: string | null;
  amountCents: number;
  notes: string | null;
  cadence: Recurrence["cadence"];
  interval: number;
  nextDate: string;
  /** Null lets the server take the day from `nextDate`. */
  anchorDay?: number | null;
}

interface RecurrenceResponse {
  recurrence: Recurrence;
}

/** A schedule feeds the list, the upcoming report (under ["summary"]) and the plan's upcoming column. */
function invalidateSchedules(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: ["recurrences"] });
  void client.invalidateQueries({ queryKey: ["summary"] });
  void client.invalidateQueries({ queryKey: ["budget"] });
}

export function useCreateRecurrence() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: RecurrenceInput) => api.post<RecurrenceResponse>("/api/v1/recurrences", input),
    onSuccess: () => invalidateSchedules(client),
  });
}

export function useUpdateRecurrence() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; patch: Partial<RecurrenceInput> }) =>
      api.patch<RecurrenceResponse>(`/api/v1/recurrences/${encodeURIComponent(vars.id)}`, vars.patch),
    onSuccess: () => invalidateSchedules(client),
  });
}

export function useDeleteRecurrence() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: true; id: string }>(`/api/v1/recurrences/${encodeURIComponent(id)}`),
    onSuccess: () => invalidateSchedules(client),
  });
}

export function useRecurrences(enabled = true) {
  return useQuery({
    queryKey: ["recurrences"],
    enabled,
    queryFn: () => api.get<RecurrencesResponse>("/api/v1/recurrences"),
    select: (d) => d.recurrences,
  });
}

export function recurrenceCadenceLabel(r: Pick<Recurrence, "cadence" | "interval">): string {
  const unit = r.cadence === "daily"
    ? "day"
    : r.cadence === "weekly"
      ? "week"
      : r.cadence === "yearly"
        ? "year"
        : "month";
  return r.interval === 1 ? `every ${unit}` : `every ${r.interval} ${unit}s`;
}
