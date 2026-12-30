import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { HouseholdUser } from "@/lib/types";

import { useAuthStatus } from "./auth";

export const MEMBERS_PATH = "/api/v1/auth/members";
export type Member = HouseholdUser & { passkeyCount: number; hasPassword: boolean };

/** Everyone in the household, and the name for an ID. Nobody is listed on a server without login. */
export function useMembers() {
  const { data } = useAuthStatus();
  const userId = data?.authenticated === false ? undefined : data?.user?.id;
  // The Household settings read the same list under the same key.
  const { data: list, isLoading } = useQuery({
    queryKey: ["access", userId, MEMBERS_PATH],
    enabled: userId !== undefined,
    retry: false,
    queryFn: ({ signal }) => api.get<{ members: Member[] }>(MEMBERS_PATH, signal),
  });
  const members = list?.members ?? [];
  return { members, personName: (id: string) => members.find((person) => person.id === id)?.name ?? (isLoading ? "…" : "someone who left") };
}
