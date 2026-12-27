import { useState } from "react";

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    action().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Something went wrong. Try again.")).finally(() => setBusy(false));
  }
  return { busy, error, run };
}
