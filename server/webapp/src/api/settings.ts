import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { HouseholdMonth } from "../../../src/month";
import { api } from "@/lib/api";

import { invalidateLedger } from "./invalidateLedger";
import { qk } from "./keys";

export const SALARY_DAY_MIN = 1;
export const SALARY_DAY_MAX = 28;

export function useSalaryDay() {
  return useQuery({
    queryKey: qk.salaryDay,
    queryFn: async () => (await api.get<{ salaryDay: number }>("/api/v1/settings/salary-day")).salaryDay,
  });
}

export type MonthPreview = HouseholdMonth & { next: { month: string; startDate: string; endDate: string } };

export function useMonthPreview(startDay: number | null) {
  return useQuery({
    queryKey: [...qk.monthPreview, startDay],
    enabled: startDay !== null,
    queryFn: () => api.get<MonthPreview>(`/api/v1/month?startDay=${startDay}`),
  });
}

export function useSetSalaryDay() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (salaryDay: number) => api.put<{ salaryDay: number }>("/api/v1/settings/salary-day", { salaryDay }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: qk.salaryDay });
      void client.invalidateQueries({ queryKey: qk.monthPreview });
      invalidateLedger(client);
    },
  });
}
