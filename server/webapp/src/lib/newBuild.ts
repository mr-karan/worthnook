import { claimReload } from "./staleBuildRecovery";

/** Things a reload would lose although the page behind them has changed: a form, a conversation, an Undo button. */
const OPEN_WORK = '[role="dialog"], [role="alertdialog"], aside[aria-label="Assistant"], [data-slot="toast"]';
const CHECK_MS = 15 * 60_000;

interface Options {
  router: { state: { location: { pathname: string } }; subscribe(listener: (state: { location: { pathname: string } }) => void): unknown };
  /** True while a save is still on its way. */
  isSaving: () => boolean;
  serviceWorker?: Pick<ServiceWorkerContainer, "controller" | "getRegistration" | "addEventListener">;
  reload?: () => void;
  now?: () => number;
}

/**
 * Moves an open page to a new version once its service worker has taken over. Until then the page runs the old code.
 * It reloads at once if nobody has touched the page since it opened. Otherwise it waits for the next page change,
 * which leaves the old page's input behind anyway.
 */
export function followNewBuilds({ router, isSaving, serviceWorker = navigator.serviceWorker, reload = () => window.location.reload(), now = Date.now }: Options) {
  // Denied in some private windows, and absent without HTTPS.
  if (!serviceWorker) return;
  let controlled = !!serviceWorker.controller;
  let ready = false, touched = false, checkedAt = now();
  let { pathname } = router.state.location;

  const move = () => {
    if (ready && !touched && !isSaving() && !document.querySelector(OPEN_WORK) && claimReload({ now })) reload();
  };
  for (const event of ["pointerdown", "keydown", "input"]) window.addEventListener(event, () => { touched = true; }, { capture: true, passive: true });
  serviceWorker.addEventListener("controllerchange", () => {
    // The first worker a page ever gets came with the code it already runs.
    ready = controlled;
    controlled = true;
    move();
  });
  router.subscribe(({ location }) => {
    if (location.pathname === pathname) return;
    pathname = location.pathname;
    touched = false;
    move();
  });
  // An installed app can stay open for days, and a browser looks for a new worker only when a page loads.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || now() - checkedAt < CHECK_MS) return;
    checkedAt = now();
    void serviceWorker.getRegistration("/app/").then((registration) => registration?.update()).catch(() => undefined);
  });
}
