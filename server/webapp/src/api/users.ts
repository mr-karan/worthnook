import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata, setCurrencyRegistry } from "@/lib/money";
import type { UsersResponse } from "@/lib/types";

import { qk } from "./keys";


export function applyHouseholdCurrencyMetadata(response: UsersResponse): boolean {
  setCurrencyRegistry(response.currencies ?? []);
  return setActiveCurrencyMetadata(response.currencyCode, response.minorDigits);
}

export function useUsers(enabled = true) {
  const query = useQuery({
    queryKey: qk.users,
    enabled,
    retry: false,
    queryFn: async () => {
      try {
        const res = await api.get<UsersResponse>("/api/v1/users");
        applyHouseholdCurrencyMetadata(res);
        return res;
      } catch (error) {
        resetActiveCurrencyMetadata();
        throw error;
      }
    },
  });
  return {
    ...query,
    data: query.data?.users,
    aiEnabled: enabled && query.data?.aiEnabled === true,
    timezone: query.data?.timezone || null,
  };
}
