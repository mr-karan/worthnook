import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { AuthStatus, Owner } from "@/lib/types";

export const AUTH_STATUS_KEY = ["auth", "status"] as const;

export function useAuthStatus() {
  return useQuery({ queryKey: AUTH_STATUS_KEY, queryFn: () => api.get<AuthStatus>("/api/v1/auth/status"), retry: false });
}

export const authApi = {
  login: (username: string, password: string) => api.post<{ user: Owner }>("/api/v1/auth/login", { username, password }),
  setup: (body: { username: string; name: string; password: string }) => api.post<{ user: Owner }>("/api/v1/auth/setup", body),
  logout: () => api.post<{ ok: true }>("/api/v1/auth/logout"),
  changePassword: (currentPassword: string, newPassword: string) =>
    api.post<{ ok: true }>("/api/v1/auth/password", { currentPassword, newPassword }),
};
