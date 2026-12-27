/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { Link, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { KeepNotified } from "@/components/shell/KeepNotified";
import { NotificationsPanel } from "@/pages/settings/NotificationsPanel";
import { mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { pushScript, stubPush } from "@/test/push";

const path = "/api/v1/auth/push";

/** Remembers the address it was given, as the real one does. */
function server({ publicKey = "AQID", testError = null as string | null, alerts = [] as object[] } = {}) {
  const saved = { publicKey, endpoint: null as string | null };
  const calls = mockServer({
    [`GET ${path}`]: () => ({ ...saved }),
    [`PUT ${path}`]: ({ body }: { body: unknown }) => { saved.endpoint = (body as { endpoint: string }).endpoint; return { added: true }; },
    [`POST ${path}/test`]: { error: testError },
    [`DELETE ${path}`]: () => { saved.endpoint = null; return { deleted: true }; },
    "GET /api/v1/alerts": { alerts },
  });
  return { calls, saved };
}
// The page around these also asks who is signed in.
const made = (calls: { method: string; path: string }[]) => calls.filter(call => call.path !== "/api/v1/auth/status").map(call => `${call.method} ${call.path.replace(path, "push")}`);

beforeEach(() => { stubMatchMedia(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("one tap turns notifications on and sends a test, and another turns them off", async () => {
  const { pushManager, clearAppBadge } = stubPush();
  const { calls } = server();
  renderPage("/", <NotificationsPanel />);
  await screen.findByText("Names and amounts can show on the lock screen.");
  fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
  await screen.findByRole("button", { name: "Turn off" });
  expect(made(calls)).toEqual(["GET push", "PUT push", "POST push/test"]);
  expect(calls.find(call => call.method === "PUT")!.body).toEqual({ endpoint: "https://web.push.apple.com/1", p256dh: "point", auth: "auth" });
  fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
  await screen.findByRole("button", { name: "Turn on" });
  expect(made(calls).at(-1)).toBe("DELETE push");
  expect(await pushManager.getSubscription()).toBe(null);
  expect(clearAppBadge).toHaveBeenCalled();
});

test("a refusal, a failed test and a phone that needs the installed app each say what to do", async () => {
  stubPush({ ask: "denied" });
  const { calls } = server();
  renderPage("/", <NotificationsPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Allow them for Worthnook in this device’s settings");
  expect(made(calls)).toEqual([]);
  cleanup();

  stubPush();
  server({ testError: "The push service answered 500" });
  renderPage("/", <NotificationsPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Notifications are on, but the test failed. The push service answered 500.");
  cleanup();

  vi.unstubAllGlobals();
  stubMatchMedia();
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X)" });
  renderPage("/", <NotificationsPanel />);
  screen.getByText(/choose Add to Home Screen/);
});

test("signing in again resumes, a new server key subscribes again, and the icon shows what is open", async () => {
  const { pushManager, setAppBadge } = stubPush({ permission: "granted" });
  await pushManager.subscribe({ applicationServerKey: new Uint8Array([9, 9, 9]) });
  const { calls, saved } = server({ alerts: [{}, {}] });
  renderPage("/", <KeepNotified />);
  await waitFor(() => expect(setAppBadge).toHaveBeenCalledWith(2));
  expect(saved.endpoint).toBe("https://web.push.apple.com/2");
  cleanup();
  calls.length = 0;
  renderPage("/", <KeepNotified />);
  await waitFor(() => expect(made(calls)).toEqual(["GET push", "GET /api/v1/alerts"]));
});

test("without notifications nothing is asked of the server", async () => {
  stubPush({ permission: "granted" });
  const { calls } = server();
  renderPage("/", <KeepNotified />);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(made(calls)).toEqual([]);
});

test("the service worker shows the message, and a tap opens its page in the app already open", async () => {
  const { worker } = stubPush();
  server();
  function Where() { return <><p>At {useLocation().pathname}</p><Link to="/">Home</Link></>; }
  renderPage("*", <><KeepNotified /><Where /></>, "/overview");

  const showNotification = vi.fn(), setAppBadge = vi.fn(async () => undefined), openWindow = vi.fn();
  const page = { url: "https://budget.example/app/overview", focus: vi.fn(), postMessage: (data: object) => worker.dispatchEvent(new MessageEvent("message", { data })) };
  let windows: object[] = [page];
  const on = pushScript({ registration: { showNotification }, navigator: { setAppBadge }, clients: { matchAll: async () => windows, openWindow } });
  const message = { title: "Worthnook", body: "Rent is due.", navigate: "https://budget.example/app/bills", app_badge: "2" };
  const run = async (type: string, event: object) => { let done: unknown; on[type]!({ ...event, waitUntil: (work: unknown) => { done = work; } }); await done; };
  await run("push", { data: { json: () => ({ web_push: 8030, notification: message }) } });
  expect(showNotification).toHaveBeenCalledWith("Worthnook", { body: "Rent is due.", icon: "/app/icon-192.png", data: message.navigate });
  expect(setAppBadge).toHaveBeenCalledWith(2);

  const tapped = { notification: { data: message.navigate, close: vi.fn() } };
  await run("notificationclick", tapped);
  await screen.findByText("At /bills");
  expect(page.focus).toHaveBeenCalled();
  windows = [];
  await run("notificationclick", tapped);
  expect(openWindow).toHaveBeenCalledWith("/app/bills");
});
