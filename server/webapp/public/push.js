// Loaded into the service worker. Shows a notification from the server and opens its page.
// Safari 18.4 and later read the same message without this file.
self.addEventListener("push", (event) => {
  const { title, body, navigate, app_badge } = event.data.json().notification;
  event.waitUntil(Promise.all([
    self.registration.showNotification(title, { body, icon: "/app/icon-192.png", data: navigate }),
    app_badge && self.navigator.setAppBadge?.(Number(app_badge)).catch(() => undefined),
  ]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { pathname, search, hash } = new URL(event.notification.data);
  const page = pathname + search + hash;
  event.waitUntil(self.clients.matchAll({ type: "window" }).then(async (windows) => {
    const open = windows.find((client) => new URL(client.url).pathname.startsWith("/app/"));
    if (!open) return self.clients.openWindow(page);
    // The page moves there itself, so that nothing has to load again.
    open.postMessage({ open: page });
    return open.focus();
  }));
});
