/// <reference lib="webworker" />
import { cleanupOutdatedCaches, PrecacheController, PrecacheRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { CacheFirst } from "workbox-strategies";

declare const self: ServiceWorkerGlobalScope;

const AT_ONCE = 16;

self.importScripts("/app/push.js");

const files = self.__WB_MANIFEST as { url: string; revision: string | null }[];
const controller = new PrecacheController({
  plugins: [{
    async cacheWillUpdate({ request, response }) {
      if (response.status !== 200) return null;
      if (!request.url.endsWith(".html")) return response;
      // Another version's page, or a proxy's own, would ask for code that is not in this version.
      const code = (await response.clone().text()).match(/\/app\/(assets\/[^"]+\.js)/)?.[1];
      return files.some(({ url }) => url === code) ? response : null;
    },
  }],
});
controller.addToCacheList(files);

/**
 * Saves every file of this version. Workbox's own install does the same one file at a time, and the update
 * then never finishes for someone who opens the app for a few seconds on a slow connection.
 */
async function saveFiles(event: ExtendableEvent) {
  const waiting = [...controller.getURLsToCacheKeys()];
  const errors: unknown[] = [];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let file = waiting.shift(); file; file = waiting.shift()) {
      const [url, cacheKey] = file;
      const request = new Request(url, {
        cache: url === cacheKey ? "default" : "reload",
        credentials: "same-origin",
        integrity: controller.getIntegrityForCacheKey(cacheKey),
        priority: "low",
      });
      try {
        await Promise.all(controller.strategy.handleAll({ event, request, params: { cacheKey } }));
      } catch (error) {
        errors.push(error);
      }
    }
  }));
  // The browser then drops this version and keeps the one it has. The next visit needs only the missing files.
  if (errors.length) throw errors[0];
}

self.addEventListener("install", (event) => {
  void self.skipWaiting();
  event.waitUntil(saveFiles(event));
});
self.addEventListener("activate", (event) => {
  void controller.activate(event);
  event.waitUntil(self.clients.claim());
});

cleanupOutdatedCaches();
registerRoute(new PrecacheRoute(controller));
registerRoute(new NavigationRoute(controller.createHandlerBoundToURL("/app/index.html"), { denylist: [/^\/api\//, /^\/docs(?:\/|$)/] }));
registerRoute(/\/app\/looks\/fonts\//, new CacheFirst({ cacheName: "look-fonts" }));
