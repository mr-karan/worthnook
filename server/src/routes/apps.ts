import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { addApp, appAccess, appFields } from "../auth/apps.ts";
import { apps } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { appChanges, changesLeft, undoApp } from "../ledger/app_changes.ts";
import { clearRestorePause, withRestorePause } from "../server_settings.ts";
import { createdJson, nameField } from "./_fields.ts";
import { listed, listQuery } from "./changes.ts";
import { operation } from "./operation.ts";

/** Mounted under /tokens, so only an owner's session reaches it. */
export const appsRouter = new Hono<AppEnv>();
const missing = () => new DomainError("App not found.", 404, "app_not_found");

operation(appsRouter, "GET", "/", "list_apps", "List the apps, what each may read and change, and how many of its changes are not undone. Without credentials.", null, c => {
  const db = c.get("db");
  const left = changesLeft(db);
  return c.json({ apps: withRestorePause(db, db.select(appFields).from(apps).orderBy(apps.createdAt).all()).map(app => ({ ...app, changesLeft: left.get(app.id) ?? 0 })) });
});

operation(appsRouter, "POST", "/", "add_app", "Add an app with access to the areas you choose. Store the returned token now.",
  z.strictObject({
    name: nameField, access: appAccess,
    expiresAt: z.int().refine(t => t > Date.now(), "Choose a future expiry in epoch milliseconds.").nullish(),
  }), (c, input) => {
    const { token, app } = addApp(c.get("db"), input);
    c.header("Cache-Control", "no-store");
    return createdJson(c, "/api/v1/tokens/apps/" + app.id, { app, token });
  });

operation(appsRouter, "PATCH", "/:id", "update_app", "Rename, pause or resume an app, or replace what it may read and change.",
  z.strictObject({ name: nameField.optional(), paused: z.boolean().optional(), access: appAccess.optional() })
    .refine(input => Object.keys(input).length > 0, "Supply something to change."), (c, patch) => {
    const app = c.get("db").update(apps).set(patch).where(eq(apps.id, c.req.param("id"))).returning(appFields).get();
    if (!app) throw missing();
    if (patch.paused !== undefined) clearRestorePause(c.get("db"), app.id);
    return c.json({ app });
  });

operation(appsRouter, "DELETE", "/:id", "remove_app", "Remove an app and its token. What it saved stays. To take that back, use undo_app first.", null, c => {
  const app = c.get("db").delete(apps).where(eq(apps.id, c.req.param("id"))).returning({ id: apps.id }).get();
  if (!app) throw missing();
  return c.json({ ...app, deleted: true });
});

/** What an app may do, for the app itself. */
export const ownAppRouter = new Hono<AppEnv>();
operation(ownAppRouter, "GET", "/", "get_app", "For an app's own token: read its name, what it may read and change, and when it expires.", null, c => {
  const app = c.get("app");
  if (!app) throw new DomainError("This is for an app's token.", 404, "app_not_found");
  c.header("Cache-Control", "no-store");
  return c.json({ app: { name: app.name, access: app.access, expiresAt: app.expiresAt } });
}, { reply: z.object({ app: z.object({ name: z.string(), access: appAccess, expiresAt: z.int().nullable() }) }) });

/** Refuses an app that is gone, and an ID that belongs to something else. */
function existing(db: AppEnv["Variables"]["db"], id: string) {
  if (!db.select({ id: apps.id }).from(apps).where(eq(apps.id, id)).get()) throw missing();
  return id;
}

operation(appsRouter, "GET", "/:id/changes", "list_app_changes",
  "List what an app changed, newest first, with the first five rows before and after and whether each is undone.", listQuery, (c, page) => {
    const db = c.get("db");
    return c.json({ changes: appChanges(db, existing(db, c.req.param("id")), page).map(({ undone, ...change }) => ({ ...listed(change), undone })) });
  });

operation(appsRouter, "POST", "/:id/undo", "undo_app",
  "Undo everything an app changed, each change on its own. One that later changes touched or depend on stays whole, and is listed in kept.", null, c => {
    const db = c.get("db");
    return c.json(undoApp(db, existing(db, c.req.param("id"))));
  });
