import { expect, test } from "vitest";

import { createSession, hashToken } from "../auth/sessions.ts";
import { apps, users } from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const path = "/api/v1/tokens/apps";
const bearer = (token: string) => ({ authorization: "Bearer " + token });

function household(requireAuth = true) {
  const { app, db } = testApp({ requireAuth });
  const person = (username: string, role: "owner" | "member") => {
    const { id } = db.insert(users).values({ id: crypto.randomUUID(), name: username, username, role }).returning().get();
    return bearer(createSession(db, id).token);
  };
  return { app, db, owner: person("asha", "owner"), member: person("ravi", "member") };
}

test("an owner adds an app, sees its token once, changes what it may do, and removes it", async () => {
  const { app, db, owner } = household();
  const access = { transactions: "change", bills: "read" };
  const added = await send(app, "POST", path, { name: "Bill calendar", access }, owner);
  expect(added).toMatchObject({ status: 201, body: { app: { name: "Bill calendar", access, paused: false, expiresAt: null, lastUsedAt: null } } });
  expect(added.headers.get("cache-control")).toBe("no-store");
  const { token, app: { id, prefix } } = added.body;
  expect(token).toMatch(/^wnk_app_[\w-]{43}$/);
  expect(prefix).toBe(token.slice(0, 14));
  expect(db.select().from(apps).get()!.tokenHash).toBe(hashToken(token));
  const list = (await send(app, "GET", path, undefined, owner)).body;
  expect(list.apps).toMatchObject([{ id, access }]);
  for (const secret of [token, "tokenHash"]) expect(JSON.stringify(list)).not.toContain(secret);
  const item = `${path}/${id}`;
  expect((await send(app, "PATCH", item, { name: "Calendar", access: { bills: "read" }, paused: true }, owner)).body.app)
    .toMatchObject({ name: "Calendar", access: { bills: "read" }, paused: true });
  expect((await send(app, "DELETE", item, undefined, owner)).body).toEqual({ id, deleted: true });
  expect((await send(app, "DELETE", item, undefined, owner)).status).toBe(404);
  expect((await send(app, "PATCH", item, { paused: false }, owner)).status).toBe(404);
});

test.each([
  [{}], [{ bills: "write" }], [{ everything: "read" }], [{ bills: "read", passwords: "read" }], [{ payees: "change" }], [{ reports: "change" }], ["full"], [["bills"]],
])("access %j is refused", async access => {
  const { app, db, owner } = household();
  expect((await send(app, "POST", path, { name: "App", access }, owner)).status).toBe(400);
  expect(db.select().from(apps).all()).toEqual([]);
});

test("only an owner's own session manages apps, even on an open server", async () => {
  for (const requireAuth of [true, false]) {
    const { app, owner, member } = household(requireAuth);
    const input = { name: "App", access: { bills: "read" } };
    const { token } = (await send(app, "POST", path, input, owner)).body;
    const full = (await send(app, "POST", "/api/v1/tokens", { name: "Agent", scope: "full" }, owner)).body.token;
    for (const [who, status] of [[{}, 401], [member, 403], [bearer(token), 403], [bearer(full), 403]] as const) {
      expect((await send(app, "GET", path, undefined, who)).status).toBe(status);
      expect((await send(app, "POST", path, input, who)).status).toBe(status);
    }
  }
});

