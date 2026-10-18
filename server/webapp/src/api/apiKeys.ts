import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

import { qk } from "./keys";

// The signed-in user's API keys, for clients that are not this browser (CLI,
// MCP, iPhone, SMS Shortcut). A key acts only as the user who created it.

export const API_KEY_SCOPES = ["read", "write"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export interface ApiKey {
  id: string;
  name: string;
  scopes: ApiKeyScope[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  /** A revoked key stays in the list and no longer works. */
  revoked: boolean;
}

export interface CreateApiKeyBody {
  name: string;
  scopes: ApiKeyScope[];
  expiresInDays?: number;
}

export function useApiKeys() {
  return useQuery({
    queryKey: qk.apiKeys,
    queryFn: async () => (await api.get<{ keys: ApiKey[] }>("/api/v1/keys")).keys,
  });
}

/** The secret exists only in this response. The server does not show it again. */
export function useCreateApiKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateApiKeyBody) => api.post<{ key: ApiKey; secret: string }>("/api/v1/keys", body),
    onSuccess: () => client.invalidateQueries({ queryKey: qk.apiKeys }),
  });
}

export function useRevokeApiKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ key: ApiKey }>(`/api/v1/keys/${encodeURIComponent(id)}`),
    onSuccess: () => client.invalidateQueries({ queryKey: qk.apiKeys }),
  });
}
