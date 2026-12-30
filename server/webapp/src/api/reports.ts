import { queryOptions, useQuery } from "@tanstack/react-query";
import type { Forecast, Goal, MonthReview, RecurringFlag, RecurringMonth, SpendingRoom, SuggestedBill } from "../../../src/report_types";
import { api } from "@/lib/api";
import { LEDGER } from "./ledger";

export type { Forecast, Goal, MonthReview, SpendingRoom, SuggestedBill };

interface Reports {
  "spending-room": SpendingRoom;
  goals: Goal[];
  review: MonthReview;
  forecast: Forecast;
  /** Null until spending has used up money received earlier. */
  "age-of-money": { days: number | null };
  recurring: { asOf: string; monthly: RecurringMonth[]; flags: RecurringFlag[]; suggestions: SuggestedBill[] };
}

export function reportQuery<K extends keyof Reports>(name: K, params: Record<string, string> = {}) {
  const query = new URLSearchParams(params).toString();
  return queryOptions({
    queryKey: [LEDGER, "reports", name, query],
    queryFn: ({ signal }) => api.get<Reports[K]>("/api/v1/reports/" + name + (query ? "?" + query : ""), signal),
  });
}

export const useReport = <K extends keyof Reports>(name: K, params: Record<string, string> = {}, enabled = true) =>
  useQuery({ ...reportQuery(name, params), enabled });
