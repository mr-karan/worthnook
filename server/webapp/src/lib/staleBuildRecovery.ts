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

/** At most one automatic reload in 30 seconds, so none can repeat forever. Hardened browser modes deny storage, and then there is none. */
export function claimReload({ now = Date.now, storage }: Pick<RecoveryOptions, "now" | "storage"> = {}): boolean {
  try {
    const store = storage ?? window.sessionStorage;
    const last = store.getItem(RECOVERY_KEY);
    if (last !== null && now() - Number(last) < RECOVERY_COOLDOWN_MS) return false;
    store.setItem(RECOVERY_KEY, String(now()));
    return true;
  } catch {
    return false;
  }
}

/** A deploy removed this tab's hashed lazy-route asset; reload once, and the session guard stops a reload loop. */
export async function recoverFromStaleBuild(options: RecoveryOptions = {}): Promise<boolean> {
  const reload = options.reload ?? (() => window.location.reload());
  const serviceWorker = options.serviceWorker ?? navigator.serviceWorker;
  if (!claimReload(options)) return false;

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
