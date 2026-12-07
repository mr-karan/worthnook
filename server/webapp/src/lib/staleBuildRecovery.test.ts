import { describe, expect, test, vi } from "vitest";

import { recoverFromStaleBuild } from "./staleBuildRecovery";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

describe("stale build recovery", () => {
  test("updates a waiting service worker before reloading", async () => {
    const storage = memoryStorage();
    const update = vi.fn();
    const postMessage = vi.fn();
    const reload = vi.fn();

    const recovered = await recoverFromStaleBuild({
      now: () => 1_000,
      reload,
      storage,
      serviceWorker: {
        getRegistration: vi.fn().mockResolvedValue({ update, waiting: { postMessage } }),
      },
    });

    expect(recovered).toBe(true);
    expect(update).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(reload).toHaveBeenCalledOnce();
  });

  test("does not enter a reload loop when the replacement build also fails", async () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    const serviceWorker = { getRegistration: vi.fn().mockResolvedValue(undefined) };

    await recoverFromStaleBuild({ now: () => 1_000, reload, storage, serviceWorker });
    const recovered = await recoverFromStaleBuild({
      now: () => 2_000,
      reload,
      storage,
      serviceWorker,
    });

    expect(recovered).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
  });
});
