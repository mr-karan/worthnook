import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

import { qk } from "./keys";

export type ConnectionScope = "read" | "write";
export type RequestedScope = ConnectionScope | "offline_access";

export type ClientIdentity =
  | { kind: "metadata_document"; name: string; host: string }
  | { kind: "self_described"; name: string };

export interface Connection {
  clientId: string;
  client: ClientIdentity;
  scopes: ConnectionScope[];
  mayRefresh: boolean;
  connectedAt: number;
}

export interface ConnectRequest {
  client: ClientIdentity;
  callbackHost: string;
  requested: RequestedScope[];
}

interface Next {
  next: string;
}

export function useConnections() {
  return useQuery({
    queryKey: qk.connections,
    queryFn: async () => (await api.get<{ connections: Connection[] }>("/api/v1/oauth/connections")).connections,
  });
}

export function useDisconnect() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (clientId: string) => api.del<{ ok: true }>(`/api/v1/oauth/connections/${encodeURIComponent(clientId)}`),
    onSuccess: () => client.invalidateQueries({ queryKey: qk.connections }),
  });
}

export const connectApi = {
  resume: async (oauthQuery: string) => (await api.post<Next>("/api/v1/oauth/continue", { oauthQuery })).next,
  describe: (oauthQuery: string) => api.post<ConnectRequest>("/api/v1/oauth/consent/describe", { oauthQuery }),
  connect: async (oauthQuery: string, scopes: RequestedScope[]) =>
    (await api.post<Next>("/api/v1/oauth/consent", { oauthQuery, accept: true, scopes })).next,
  cancel: async (oauthQuery: string) => (await api.post<Next>("/api/v1/oauth/consent", { oauthQuery, accept: false })).next,
};

export function signedRequest(search: string): string | undefined {
  const query = search.startsWith("?") ? search.slice(1) : search;
  return new URLSearchParams(query).has("sig") ? query : undefined;
}

export function loadPage(next: string): void {
  window.location.assign(next);
}
