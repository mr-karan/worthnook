import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";

import type { AppEnv } from "../app.ts";
import { createSession } from "../auth/sessions.ts";
import { configureSqliteConnection } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { seedSettings } from "../db/test_database.ts";
import { send, testApp } from "../test_support.ts";
import { ledgerEtag } from "./ledger_etag.ts";

afterEach(() => { vi.useRealTimers(); });

const path = "/api/v1/bootstrap";
const bearer = (token: string) => ({ authorization: "Bearer " + token });

test("an unchanged read is a 304, and a changed one is not", async () => {
  const { app, db } = testApp();
  await send(app, "POST", "/api/v1/accounts", { name: "Bank", openingBalanceCents: 100_00 });
  const first = await send(app, "GET", path);
  const etag = first.headers.get("etag")!;
  expect([first.status, first.headers.get("cache-control")]).toEqual([200, "private, no-cache"]);

  const same = await app.request(path, { headers: { "if-none-match": etag, "accept-encoding": "gzip" } });
  expect([same.status, await same.text(), same.headers.get("etag")]).toEqual([304, "", etag]);
  expect((await app.request("/api/v1/accounts", { headers: { "if-none-match": etag } })).status).toBe(200);

  // A restart counts writes from zero again, so its tags must differ even at the same count.
  expect((await send(testApp({}, db).app, "GET", path, undefined, { "if-none-match": etag })).status).toBe(200);

  await send(app, "POST", "/api/v1/accounts", { name: "Cash" });
  const changed = await send(app, "GET", path, undefined, { "if-none-match": etag });
  expect([changed.status, changed.body.accounts.length]).toEqual([200, 2]);
});

test("a refused read has no tag", async () => {
  const { app } = testApp();
  const res = await send(app, "GET", "/api/v1/budget/plan?month=December");
  expect([res.status, res.headers.get("etag")]).toEqual([400, null]);
});

test("a write while a read is being answered makes its tag stale, never current", async () => {
  const { db } = testApp();
  const name = () => db.select().from(schema.accounts).get()!.name;
  db.insert(schema.accounts).values({ id: "a", name: "Old", kind: "cash" }).run();
  let during = () => { db.update(schema.accounts).set({ name: "New" }).run(); };
  const app = new Hono<AppEnv>().use((c, next) => { c.set("db", db); return next(); }, ledgerEtag())
    .get("/", async (c) => { const read = name(); await null; during(); return c.text(read); });
  const res = await app.request("/");
  during = () => {};
  expect(await res.text()).toBe("Old");
  expect(await (await app.request("/", { headers: { "if-none-match": res.headers.get("etag")! } })).text()).toBe("New");
});

test("a tag never outlives the right to read, or works for another user", async () => {
  const { app, db } = testApp({ requireAuth: true });
  const signIn = (name: string, role: "owner" | "member") => {
    const id = db.insert(schema.users).values({ id: crypto.randomUUID(), name, username: name, role }).returning().get().id;
    return { id, headers: bearer(createSession(db, id).token) };
  };
  const owner = signIn("owner", "owner"), one = signIn("one", "member"), two = signIn("two", "member");
  const read = (headers: Record<string, string>, tag?: string | null) => send(app, "GET", path, undefined, { ...headers, ...(tag && { "if-none-match": tag }) });
  const issued = (await send(app, "POST", "/api/v1/tokens", { name: "Agent", scope: "read-only" }, owner.headers)).body;
  const agent = bearer(issued.token);
  await read(agent); // The first use of a token is itself a write.

  const tags = await Promise.all([owner.headers, one.headers, two.headers, agent].map(async headers => (await read(headers)).headers.get("etag")));
  expect((await read(one.headers, tags[1])).status).toBe(304);
  expect((await read(two.headers, tags[1])).body.user.username).toBe("two");
  expect((await read(one.headers, tags[0])).body.user.username).toBe("one");
  expect((await read(agent, tags[0])).body.user).toBeUndefined();

  await send(app, "PATCH", "/api/v1/tokens/" + issued.id, { paused: true }, owner.headers);
  expect((await read(agent, tags[3])).status).toBe(403);
  const fresh = (await read(one.headers)).headers.get("etag");
  db.update(schema.users).set({ disabled: true }).where(eq(schema.users.id, one.id)).run();
  expect((await read(one.headers, fresh)).status).toBe(401);
  await send(app, "POST", "/api/v1/auth/logout", {}, owner.headers);
  expect((await read(owner.headers, tags[0])).status).toBe(401);
  expect((await read({}, tags[0])).status).toBe(401);
});

test("answers change at the household's midnight, not the server's", async () => {
  const { app } = testApp();
  await send(app, "PATCH", "/api/v1/settings", { timezone: "Asia/Kolkata" });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-31T18:29:59Z") });
  const before = await send(app, "GET", path);
  vi.setSystemTime(Date.parse("2026-12-31T18:30:00Z"));
  const after = await send(app, "GET", path, undefined, { "if-none-match": before.headers.get("etag")! });
  expect([before.body.today, after.body.today]).toEqual(["2026-12-31", "2027-01-01"]);
});

test("another process's commit is seen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "worthnook-etag-"));
  try {
    const open = () => { const sqlite = new Database(join(dir, "ledger.db")); configureSqliteConnection(sqlite); return sqlite; };
    const ours = open(), theirs = open();
    const db = drizzle(ours, { schema });
    migrate(db, { migrationsFolder: "./drizzle" });
    seedSettings(db);
    const { app } = testApp({}, db);
    const read = (tag = "") => send(app, "GET", "/api/v1/accounts", undefined, { "if-none-match": tag });
    const etag = (await read()).headers.get("etag")!;
    expect((await read(etag)).status).toBe(304);
    theirs.run("INSERT INTO accounts (id, name, kind, opening_balance_cents) VALUES ('a', 'Theirs', 'cash', 0)");
    expect((await read(etag)).body.accounts).toMatchObject([{ name: "Theirs" }]);
    theirs.close();
    ours.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only reads of the ledger have a tag", async () => {
  const { app, db } = testApp({ requireAuth: true });
  const id = db.insert(schema.users).values({ id: "u", name: "Owner", username: "owner", role: "owner" }).returning().get().id;
  const headers = bearer(createSession(db, id).token);
  for (const url of ["/api/v1/health", "/api/v1/auth/status", "/api/v1/tokens"]) {
    const res = await app.request(url, { headers });
    expect([res.status, res.headers.get("etag")], url).toEqual([200, null]);
  }
});
