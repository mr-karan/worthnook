import { useSyncExternalStore } from "react";

interface InstallPrompt extends Event { prompt: () => Promise<unknown> }

let offer: InstallPrompt | null = null;
const listeners = new Set<() => void>();
function set(next: InstallPrompt | null) {
  offer = next;
  for (const listener of listeners) listener();
}

export const installed = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
/** An iPad says it is a Mac, but no Mac has a touch screen. */
export const isApplePhone = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

/** Browsers other than Safari say once, early, that the app can be installed. */
export function keepInstallOffer() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    set(event as InstallPrompt);
  });
  window.addEventListener("appinstalled", () => set(null));
}

/** Installs, or tells how to. Null when it is installed or the browser cannot. */
export function useInstall(): { kind: "prompt"; install: () => void } | { kind: "steps" } | null {
  const current = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => offer);
  if (installed()) return null;
  if (current) return { kind: "prompt", install: () => { set(null); void current.prompt(); } };
  return isApplePhone() ? { kind: "steps" } : null;
}
