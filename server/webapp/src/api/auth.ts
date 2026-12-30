import { queryOptions, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { setActiveCurrencyMetadata } from "@/lib/money";
import type { AuthStatus, Owner } from "@/lib/types";

export const AUTH_STATUS_KEY = ["auth", "status"] as const;

export const authStatusQuery = queryOptions({
  queryKey: AUTH_STATUS_KEY,
  queryFn: async ({ signal }) => {
    const status = await api.get<AuthStatus>("/api/v1/auth/status", signal);
    // Before anything can draw: the figures may already be here.
    setActiveCurrencyMetadata(status.currencyCode, status.minorDigits);
    return status;
  },
  retry: false,
});

export const useAuthStatus = () => useQuery(authStatusQuery);

export const authApi = {
  login: (username: string, password: string) => api.post<{ user: Owner }>("/api/v1/auth/login", { username, password }),
  setup: (body: { username: string; name: string; password: string }, invite?: string) =>
    api.post<{ recoveryCodes: string[] }>(invite ? "/api/v1/auth/invites/accept" : "/api/v1/auth/setup", invite ? { ...body, token: invite } : body),
  recover: (username: string, code: string) => api.post("/api/v1/auth/recovery/login", { username, code }),
  logout: () => api.post<{ ok: true }>("/api/v1/auth/logout"),
  changePassword: (currentPassword: string | undefined, newPassword: string) =>
    api.post<{ ok: true }>("/api/v1/auth/password", { currentPassword, newPassword }),
};
