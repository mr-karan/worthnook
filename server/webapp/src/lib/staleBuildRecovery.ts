const RECOVERY_KEY = "worthnook:stale-build-recovery";
const RECOVERY_COOLDOWN_MS = 30_000;

type RecoveryOptions = {
  now?: () => number;
  reload?: () => void;
  storage?: Pick<Storage, "getItem" | "setItem">;
  serviceWorker?: {
    getRegistration(scope?: string): Promise<
      | {
          update(): Promise<void>;
          waiting?: { postMessage(message: unknown): void } | null;
        }
      | undefined
    >;
  };
};

/** Recover an open tab whose hashed lazy-route asset is unavailable after a
 * deployment. Update the service worker and reload once; the session guard
 * preserves the visible error boundary if recovery fails. */
export async function recoverFromStaleBuild(options: RecoveryOptions = {}): Promise<boolean> {
  const now = options.now ?? Date.now;
  const reload = options.reload ?? (() => window.location.reload());
  const storage = options.storage ?? window.sessionStorage;
  const serviceWorker = options.serviceWorker ?? navigator.serviceWorker;
  let recoveredValue: string | null = null;
  try {
    recoveredValue = storage.getItem(RECOVERY_KEY);
  } catch {
    // Without a durable loop guard, leave recovery to the visible error
    // boundary instead of risking a refresh loop in hardened browser modes.
    return false;
  }
  const recoveredAt = recoveredValue === null ? Number.NaN : Number(recoveredValue);

  if (Number.isFinite(recoveredAt) && now() - recoveredAt < RECOVERY_COOLDOWN_MS) {
    return false;
  }

  try {
    storage.setItem(RECOVERY_KEY, String(now()));
  } catch {
    return false;
  }

  try {
    const registration = await serviceWorker.getRegistration("/app/");
    await registration?.update();
    registration?.waiting?.postMessage({ type: "SKIP_WAITING" });
  } catch {
    // A reload still recovers non-PWA tabs and remains the safest fallback if
    // the update check is offline or the browser denies service-worker access.
  }

  reload();
  return true;
}
