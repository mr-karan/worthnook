import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";

import { LEDGER } from "@/api/ledger";
import { api } from "@/lib/api";

/** Follows a notification to its page, and keeps the number on the app's icon right while the app is open. */
export function KeepNotified() {
  const navigate = useNavigate();
  const [on, setOn] = useState(false);
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const follow = ({ data }: MessageEvent) => {
      const page: unknown = data?.open;
      if (typeof page === "string" && page.startsWith("/app/")) void navigate(page.slice("/app".length));
    };
    worker.addEventListener("message", follow);
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      void import("@/lib/push").then(({ resumePush }) => resumePush()).then(setOn, () => undefined);
    }
    return () => worker.removeEventListener("message", follow);
  }, [navigate]);
  const { data } = useQuery({
    queryKey: [LEDGER, "alerts"], enabled: on,
    queryFn: ({ signal }) => api.get<{ alerts: unknown[] }>("/api/v1/alerts", signal),
  });
  const count = data?.alerts.length;
  useEffect(() => { if (count !== undefined) void navigator.setAppBadge?.(count).catch(() => undefined); }, [count]);
  return null;
}
