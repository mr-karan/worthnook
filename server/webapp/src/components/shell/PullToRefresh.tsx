import type { RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { cn } from "cn";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { invalidateLedger } from "@/api/ledger";
import { usePullToRefresh } from "@/lib/touch";

export function PullToRefresh({ page }: { page: RefObject<HTMLElement | null> }) {
  const client = useQueryClient();
  const { pull, busy, ready } = usePullToRefresh(page, () =>
    Promise.all([client.refetchQueries({ queryKey: AUTH_STATUS_KEY }), invalidateLedger(client)]));
  if (!pull && !busy) return null;
  return <div className="pointer-events-none relative z-raised h-0" role={busy ? "status" : undefined} aria-label={busy ? "Refreshing" : undefined}>
    <span className={cn("absolute inset-x-0 top-0 mx-auto grid size-9 place-items-center rounded-full border bg-card shadow-md", ready || busy ? "text-primary" : "text-muted-foreground")}
      style={{ translate: `0 ${busy ? 12 : pull - 40}px` }}>
      <RefreshCw className={cn("size-4", busy && "animate-spin")} style={busy ? undefined : { rotate: `${pull * 3}deg` }} aria-hidden="true" />
    </span>
  </div>;
}
