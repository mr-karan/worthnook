import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

import { qk } from "./keys";


export type UserRole = "admin" | "member";

export interface UserLogin {
  id: string;
  name: string;
  username: string;
  role: UserRole;
  canLogIn: boolean;
}

export function useAdminUsers() {
  return useQuery({
    queryKey: qk.adminUsers,
    queryFn: async () => (await api.get<{ users: UserLogin[] }>("/api/v1/admin/users")).users,
  });
}

export const adminUsersApi = {
  add: (body: { username: string; name: string; password: string; role: UserRole }) =>
    api.post<{ user: UserLogin }>("/api/v1/admin/users", body),
  rename: (id: string, body: { username?: string; name: string }) =>
    api.patch<{ user: UserLogin }>(`/api/v1/admin/users/${encodeURIComponent(id)}`, body),
  resetPassword: (id: string, password: string) =>
    api.post<{ ok: true }>(`/api/v1/admin/users/${encodeURIComponent(id)}/password`, { password }),
};
