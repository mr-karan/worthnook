import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../../../../src/app.ts";
import { insertUsers, testWebAuth } from "../../../../../src/auth/test_users.ts";
import { loadConfig } from "../../../../../src/config.ts";
import { configureSqliteConnection } from "../../../../../src/db/index.ts";
import * as schema from "../../../../../src/db/schema.ts";

const directory = process.argv[2] ?? mkdtempSync(join(tmpdir(), "worthnook-lost-response-"));
let sqlite;
let server;
let hold = null;
let blockRelease = false;
function stop(code = 0) {
  hold?.gate.resolve();
  server?.stop(true);
  sqlite?.close();
  rmSync(directory, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGTERM", () => stop());
setTimeout(() => stop(1), 20_000);
try {
  sqlite = new Database(join(directory, "ledger.db"));
  configureSqliteConnection(sqlite);
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  let app;
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/fixture/hold") {
        const { path: heldPath } = await request.json();
        hold = { path: heldPath, arrived: false, gate: Promise.withResolvers() };
        return Response.json({ ok: true });
      }
      if (path === "/fixture/held") return Response.json({ held: hold?.arrived === true });
      if (path === "/fixture/block-release") {
        blockRelease = true;
        return Response.json({ ok: true });
      }
      if (path === "/fixture/release") {
        if (blockRelease) await new Promise(() => {});
        hold?.gate.resolve();
        hold = null;
        return Response.json({ ok: true });
      }
      if (path === "/fixture/passwordless-person" && request.method === "POST") {
        insertUsers(db, [{ id: "passwordlessfixture", username: "passwordlessfixture", name: "Passwordless Fixture" }]);
        return Response.json({ ok: true });
      }
      if (hold?.path === path && request.method !== "GET") {
        const current = hold;
        current.arrived = true;
        await current.gate.promise;
      }
      return app.fetch(request);
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const policy = { trustedOrigins: [origin], secureCookies: false };
  const config = { ...loadConfig(), dataDir: directory, requireAuth: true, ai: { enabled: false }, webSession: policy };
  app = createApp({ db, web: testWebAuth(db, policy), config });
  console.log("READY " + JSON.stringify({ origin, directory }));
} catch {
  stop(1);
}
