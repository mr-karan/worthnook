import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { expect, test } from "vitest";
import * as schema from "../src/db/schema.ts";
import { seedSettings } from "../src/db/test_database.ts";
import { send, testApp } from "../src/test_support.ts";

test("token:create prints only a usable scoped token after owner setup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "worthnook-token-"));
  const path = join(dir, "test.db");
  const create = (scope: string) => spawnSync("bun", [
    "run", "--silent", "token:create", "--name", "Claude Code", "--scope", scope,
  ], { env: { ...process.env, WORTHNOOK_DB_PATH: path }, encoding: "utf8" });
  const sqlite = new Database(path);
  try {
    const first = create("full");
    expect(first.status).toBe(1);
    expect(first.stdout).toBe("");
    expect(first.stderr).toMatch(/owner/i);
    const db = drizzle(sqlite, { schema });
    seedSettings(db);
    const { app } = testApp({ requireAuth: true }, db);
    await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "local fixture password" });
    for (const scope of ["full", "read-only"]) {
      const result = create(scope);
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/^wnk_(ro_)?[\w-]{43}\n$/);
      const headers = { authorization: "Bearer " + result.stdout.trim() };
      expect((await send(app, "GET", "/api/v1/bootstrap", undefined, headers)).status).toBe(200);
      const write = await send(app, "POST", "/api/v1/accounts", { name: "Bank" }, headers);
      expect(write.status).toBe(scope === "full" ? 201 : 403);
    }
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true });
  }
});
