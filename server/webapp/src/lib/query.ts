import { QueryClient } from "@tanstack/react-query";

import { ApiError } from "./api";

// "always" so an unreachable write fails at once and is never replayed, and a read can fall back to its encrypted snapshot.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: "always",
      refetchOnReconnect: "always",
      staleTime: 30_000,
      retry: (failureCount, error) => {
        // A 4xx is the server's settled answer; only 408 and 429 retry, and a 401 goes to login.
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
