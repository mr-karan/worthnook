import { useEffect, useState } from "react";

import {
  OFFLINE_SNAPSHOT_EVENT,
  ONLINE_GET_EVENT,
  type OfflineSnapshotEventDetail,
} from "@/lib/api";

function formatFetchedAt(fetchedAt: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(fetchedAt));
}

export function OfflineSnapshotBanner() {
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);

  useEffect(() => {
    const showOffline = (event: Event) => {
      const detail = (event as CustomEvent<OfflineSnapshotEventDetail>).detail;
      if (detail && Number.isFinite(detail.fetchedAt)) setFetchedAt(detail.fetchedAt);
    };
    const showOnline = () => setFetchedAt(null);
    window.addEventListener(OFFLINE_SNAPSHOT_EVENT, showOffline);
    window.addEventListener(ONLINE_GET_EVENT, showOnline);
    return () => {
      window.removeEventListener(OFFLINE_SNAPSHOT_EVENT, showOffline);
      window.removeEventListener(ONLINE_GET_EVENT, showOnline);
    };
  }, []);

  if (fetchedAt === null) return null;
  return (
    <section
      className="shrink-0 border-b border-warning/30 bg-warning/10 px-4 py-2 text-center text-sm text-warning sm:px-8"
      role="status"
      aria-live="polite"
    >
      Offline. Data from {formatFetchedAt(fetchedAt)}.
    </section>
  );
}
