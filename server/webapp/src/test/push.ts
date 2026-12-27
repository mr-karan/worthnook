import { readFileSync } from "node:fs";
import { vi } from "vitest";

/** A browser that can subscribe. `ask` is the answer to its permission question. */
export function stubPush({ ask = "granted" as NotificationPermission, permission = "default" as NotificationPermission } = {}) {
  let current: object | null = null, made = 0;
  const pushManager = {
    getSubscription: async () => current,
    subscribe: async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
      const endpoint = `https://web.push.apple.com/${++made}`;
      return current = {
        endpoint, options: { applicationServerKey: applicationServerKey.slice().buffer },
        toJSON: () => ({ endpoint, keys: { p256dh: "point", auth: "auth" } }),
        unsubscribe: async () => { current = null; return true; },
      };
    },
  };
  const worker = Object.assign(new EventTarget(), {
    controller: null, ready: Promise.resolve({ pushManager }), getRegistration: async () => ({ pushManager }),
  });
  const setAppBadge = vi.fn(async (_count?: number) => undefined), clearAppBadge = vi.fn(async () => undefined);
  const notification = { permission, requestPermission: async () => (notification.permission = ask) };
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { serviceWorker: worker, setAppBadge, clearAppBadge }));
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", notification);
  return { worker, pushManager, setAppBadge, clearAppBadge };
}

/** public/push.js, run as the service worker runs it. */
export function pushScript(self: object): Record<string, (event: object) => void> {
  const handlers: Record<string, (event: object) => void> = {};
  Object.assign(self, { addEventListener: (type: string, handler: (event: object) => void) => { handlers[type] = handler; } });
  new Function("self", readFileSync("public/push.js", "utf8"))(self);
  return handlers;
}
