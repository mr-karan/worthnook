import { QueryClient } from "@tanstack/react-query";

import { ApiError } from "./api";

// Both network modes are "always": a write that cannot reach the server fails at
// once and is never replayed, and a read runs so the client can fall back to its encrypted snapshot.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: "always",
      refetchOnReconnect: "always",
      staleTime: 30_000,
      retry: (failureCount, error) => {
        // A 4xx is the server's settled answer, so retrying only buys skeletons and
        // layout shift. 408 and 429 are retryable; a 401 goes to login.
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          return (error.status === 408 || error.status === 429) && failureCount < 2;
        }
        return failureCount < 2;
      },
      refetchOnWindowFocus: false,
    },
    mutations: {
      networkMode: "always",
      retry: false,
    },
  },
});
