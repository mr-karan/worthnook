import { useQuery } from "@tanstack/react-query";

import { authApi } from "@/lib/api";

export function useAuthStatus() {
  return useQuery({ queryKey: ["auth", "status"], queryFn: authApi.status, retry: false });
}
