import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { serveStatic } from "hono/bun";
import { type Context, Hono } from "hono";

import type { AppEnv } from "../app.ts";
import { jsonError } from "../errors.ts";

// Resolved from this module, not CWD, so asset serving works wherever the process starts.
const thisDir = dirname(fileURLToPath(import.meta.url));
const webappDist = join(thisDir, "..", "..", "webapp", "dist");

export const webRouter = new Hono<AppEnv>();

function isApi(path: string): boolean {
  return path === "/api/v1" || path.startsWith("/api/v1/");
}

const spaIndex = () => readFileSync(join(webappDist, "index.html"), "utf8");

// Guard the API namespace before static serving so a stray dist/api/v1/*.json is never served.
webRouter.use("*", async (c, next) => {
  if (isApi(c.req.path)) return jsonError(c, 404, "not_found", "Not found");
  return next();
});

webRouter.get("/", (c) => c.redirect("/app/", 302));

// A cached root-scoped service worker can capture /app/; this one unregisters it.
const KILL_SWITCH_SW = [
  "self.addEventListener('install',()=>self.skipWaiting());",
  "self.addEventListener('activate',e=>{e.waitUntil((async()=>{",
  "await self.registration.unregister();",
  "const cs=await self.clients.matchAll({type:'window'});",
  "for(const c of cs){try{await c.navigate(c.url);}catch{}}",
  "})());});",
].join("");
webRouter.get("/sw.js", (c) => {
  c.header("Content-Type", "text/javascript");
  c.header("Cache-Control", "no-cache");
  return c.body(KILL_SWITCH_SW);
});

// Vite base '/app/' emits the SW at dist/sw.js, registered at /app/sw.js; it must never be cached.
webRouter.get("/app/sw.js", (c) => {
  c.header("Content-Type", "text/javascript");
  c.header("Cache-Control", "no-cache");
  return c.body(readFileSync(join(webappDist, "sw.js")));
});

// Entry points must revalidate: a cached one pairs an old route manifest with new assets.
function noCacheFile(c: Context<AppEnv>, file: string) {
  c.header("Cache-Control", "no-cache, must-revalidate");
  return c.body(readFileSync(join(webappDist, file)));
}

webRouter.get("/app/", (c) => {
  c.header("Cache-Control", "no-cache, must-revalidate");
  return c.html(spaIndex());
});
// sw.js loads push.js, so an old copy would outlive an update.
for (const file of ["registerSW.js", "push.js"]) {
  webRouter.get("/app/" + file, (c) => {
    c.header("Content-Type", "text/javascript");
    return noCacheFile(c, file);
  });
}
webRouter.get("/app/manifest.webmanifest", (c) => {
  c.header("Content-Type", "application/manifest+json");
  return noCacheFile(c, "manifest.webmanifest");
});

webRouter.use(
  "/app/*",
  serveStatic({
    root: webappDist,
    rewriteRequestPath: (path) => path.replace(/^\/app/, ""),
    // Files under assets/ and the themes' fonts have their content hash in their name, so a cached copy can never be stale.
    // A theme's stylesheet keeps its name, so an old copy could meet a new version of the app.
    onFound: (_path, c) => {
      if (/^\/app\/(assets\/|looks\/fonts\/.+\.woff2$)/.test(c.req.path)) c.header("Cache-Control", "public, max-age=31536000, immutable");
      else if (c.req.path.startsWith("/app/looks/")) c.header("Cache-Control", "no-cache");
      // A logo keeps its name too, but an old one harms nobody.
      else if (c.req.path.startsWith("/app/brands/")) c.header("Cache-Control", "public, max-age=604800");
    },
  }),
);

// Links made before 0.17.0 carry the token in the path.
webRouter.on("GET", ["/app/invite", "/app/invite/:token"], c => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.html(spaIndex());
});

webRouter.get("/app", (c) => c.redirect("/app/", 302));
// A missing file is a 404, never the shell: an old tab asking for a stale chunk would get HTML and hang.
webRouter.get("/app/*", (c, next) => {
  const last = c.req.path.split("/").pop() ?? "";
  if (c.req.path.startsWith("/app/assets/") || /\.[a-z0-9]+$/i.test(last)) return c.notFound();
  return next();
});
webRouter.get("/app/*", (c) => {
  c.header("Cache-Control", "no-cache, must-revalidate");
  return c.html(spaIndex());
});
