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

/** A deploy removed this tab's hashed lazy-route asset; reload once, and the session guard stops a reload loop. */
export async function recoverFromStaleBuild(options: RecoveryOptions = {}): Promise<boolean> {
  const now = options.now ?? Date.now;
  const reload = options.reload ?? (() => window.location.reload());
  const storage = options.storage ?? window.sessionStorage;
  const serviceWorker = options.serviceWorker ?? navigator.serviceWorker;
  let recoveredValue: string | null = null;
  try {
    recoveredValue = storage.getItem(RECOVERY_KEY);
  } catch {
    // Hardened browser modes deny storage, and without a loop guard a reload could repeat forever.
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
    // A reload still recovers when the update check is offline or service workers are denied.
  }

  reload();
  return true;
}
