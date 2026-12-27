import { useCallback, useSyncExternalStore } from "react";
import { matchQuery, type QueryFilters, useQueryClient } from "@tanstack/react-query";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { ErrorState } from "@/components/states";
import { ApiError } from "@/lib/api";
import { useReachable } from "@/lib/reach";

const failedRefreshes: QueryFilters = {
  type: "active",
  predicate: (query) => {
    const { status, data, error, fetchMeta } = query.state;
    if (status !== "error" || data === undefined || fetchMeta?.fetchMore) return false;
    if (matchQuery({ queryKey: AUTH_STATUS_KEY, exact: true }, query)) return false;
    return !(error instanceof ApiError && (
      error.status === 0 || error.status === 401 || (error.status >= 502 && error.details === null)
    ));
  },
};

export function OutOfDate() {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const reachable = useReachable();
  const subscribe = useCallback((notify: () => void) => cache.subscribe(notify), [cache]);
  const snapshot = useCallback(() => cache.findAll(failedRefreshes)[0]?.state.error, [cache]);
  const error = useSyncExternalStore(subscribe, snapshot);

  if (!reachable || !error) return null;
  return <ErrorState title="These figures may be out of date." message={error.message}
    onRetry={() => void client.refetchQueries(failedRefreshes)} />;
}
