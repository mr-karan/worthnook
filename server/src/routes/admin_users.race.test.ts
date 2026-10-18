import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import { testWebAuth } from "../auth/test_users.ts";
import { createLogin, listUsers } from "../auth/users.ts";
import { loadConfig } from "../config.ts";
import { configureSqliteConnection } from "../db/index.ts";
import * as schema from "../db/schema.ts";

const origin = "http://localhost:5173";
const policy = { trustedOrigins: [origin], secureCookies: false };

function open(path: string) {
  const sqlite = new Database(path);
  configureSqliteConnection(sqlite);
  const db = drizzle(sqlite, { schema });
  const web = testWebAuth(db, policy);
  const app = createApp({ db, web, config: { ...loadConfig(), webSession: policy, requireAuth: true } });
  return { sqlite, db, web, app };
}

test.each([false, true])("concurrent renames return one success and one username conflict, wrapped=%s", async (wrapped) => {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-rename-race-"));
  const first = open(join(directory, "ledger.db"));
  let second: ReturnType<typeof open> | undefined;
  try {
    migrate(first.db, { migrationsFolder: "./drizzle" });
    const ids: string[] = [];
    for (const username of ["actorone", "actortwo"]) {
      const result = await createLogin(first.db, { username, name: username, password: "race fixture password" }, { role: "admin", precondition: "any_install" });
      if (result.kind !== "created") throw new Error("Fixture login refused");
      ids.push(result.user.id);
    }
    const login = await first.app.request("/api/v1/auth/login", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "actorone", password: "race fixture password" }),
    });
    const cookie = login.headers.getSetCookie()[0]?.split(";")[0];
    if (!cookie) throw new Error("Fixture login failed");
    second = open(join(directory, "ledger.db"));
    let arrivals = 0;
    const barrier = Promise.withResolvers<void>();
    for (const connection of [first, second]) {
      const context = await connection.web.$context;
      const update = context.adapter.update.bind(context.adapter);
      context.adapter.update = async (input) => {
        if (input.model === "user") {
          arrivals += 1;
          if (arrivals === 2) barrier.resolve();
          await barrier.promise;
        }
        try {
          return await update(input);
        } catch (error) {
          if (wrapped) throw new Error("Fixture persistence wrapper", { cause: error });
          throw error;
        }
      };
    }
    const connections = [first, second];
    const responses = await Promise.all(connections.map((connection, index) => connection.app.request(`/api/v1/admin/users/${ids[index]}`, {
      method: "PATCH", headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ username: "contested" }),
    })));
    expect(arrivals).toBe(2);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const conflict = responses.find((response) => response.status === 409);
    expect(await conflict?.json()).toEqual({ error: 'Another user already has the username "contested".', code: "username_taken" });
    const people = listUsers(first.db);
    expect(people.filter((user) => user.username === "contested")).toHaveLength(1);
    expect(people.map((user) => user.id).sort()).toEqual([...ids].sort());
    expect(first.sqlite.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  } finally {
    second?.sqlite.close();
    first.sqlite.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);
