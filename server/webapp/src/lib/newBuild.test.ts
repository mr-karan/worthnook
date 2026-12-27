/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { followNewBuilds } from "./newBuild";

let clock = 0;
beforeEach(() => { clock = 1_000_000; });
afterEach(() => { sessionStorage.clear(); document.body.innerHTML = ""; });

/** An open page: `takeOver` is a new worker claiming it, `go` a page change. */
function openPage({ controlled = true, saving = () => false }: { controlled?: boolean; saving?: () => boolean } = {}) {
  const worker = new EventTarget(), update = vi.fn(), reload = vi.fn();
  let changed = (_state: { location: { pathname: string } }) => {};
  followNewBuilds({
    router: { state: { location: { pathname: "/reports" } }, subscribe: (listener) => { changed = listener; } },
    isSaving: saving, reload, now: () => clock,
    serviceWorker: Object.assign(worker, { controller: controlled ? {} : null, getRegistration: async () => ({ update }) }) as unknown as ServiceWorkerContainer,
  });
  return { reload, update, takeOver: () => worker.dispatchEvent(new Event("controllerchange")), go: (pathname: string) => changed({ location: { pathname } }) };
}
const touch = (event: string) => document.body.dispatchEvent(new Event(event, { bubbles: true }));

test("a page nobody has touched moves to the new version as soon as its worker takes over", () => {
  const page = openPage();
  page.go("/budget");
  expect(page.reload).not.toHaveBeenCalled();
  page.takeOver();
  expect(page.reload).toHaveBeenCalledOnce();
});

test("the first worker a page gets is not a new version, the next one is", () => {
  const page = openPage({ controlled: false });
  page.takeOver();
  page.go("/budget");
  expect(page.reload).not.toHaveBeenCalled();
  page.takeOver();
  expect(page.reload).toHaveBeenCalledOnce();
});

test.each(["pointerdown", "keydown", "input"])("after %s the page waits for the next page, and a filter in the address is not one", (event) => {
  const page = openPage();
  touch(event);
  page.takeOver();
  page.go("/reports");
  expect(page.reload).not.toHaveBeenCalled();
  page.go("/budget");
  expect(page.reload).toHaveBeenCalledOnce();
});

test.each(['<div role="dialog"></div>', '<div role="alertdialog"></div>', '<aside aria-label="Assistant"></aside>', '<div data-slot="toast"></div>'])("it waits while this is open: %s", (html) => {
  document.body.innerHTML = html;
  const page = openPage();
  page.takeOver();
  page.go("/budget");
  expect(page.reload).not.toHaveBeenCalled();
  document.body.innerHTML = "";
  page.go("/bills");
  expect(page.reload).toHaveBeenCalledOnce();
});

test("it waits for a save on its way", () => {
  let saving = true;
  const page = openPage({ saving: () => saving });
  page.takeOver();
  expect(page.reload).not.toHaveBeenCalled();
  saving = false;
  page.go("/budget");
  expect(page.reload).toHaveBeenCalledOnce();
});

test("workers that keep changing reload the page once in 30 seconds", () => {
  openPage().takeOver();
  const again = openPage();
  clock += 29_000;
  again.takeOver();
  expect(again.reload).not.toHaveBeenCalled();
  clock += 2_000;
  again.go("/budget");
  expect(again.reload).toHaveBeenCalledOnce();
});

test("coming back to the app looks for a new version, at most every 15 minutes", async () => {
  const page = openPage();
  const back = async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); await Promise.resolve(); };
  await back();
  expect(page.update).not.toHaveBeenCalled();
  clock += 15 * 60_000;
  await back();
  await back();
  expect(page.update).toHaveBeenCalledOnce();
});
