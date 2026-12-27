import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { addApp, appAccess, appFields } from "../auth/apps.ts";
import { apps } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { createdJson, nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

/** Mounted under /tokens, so only an owner's session reaches it. */
export const appsRouter = new Hono<AppEnv>();
const missing = () => new DomainError("App not found.", 404, "app_not_found");

operation(appsRouter, "GET", "/", "list_apps", "List the apps and what each may read and change, without credentials.", null, c =>
  c.json({ apps: c.get("db").select(appFields).from(apps).orderBy(apps.createdAt).all() }));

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
    return c.json({ app });
  });

operation(appsRouter, "DELETE", "/:id", "remove_app", "Remove an app and its token. What it saved stays.", null, c => {
  const app = c.get("db").delete(apps).where(eq(apps.id, c.req.param("id"))).returning({ id: apps.id }).get();
  if (!app) throw missing();
  return c.json({ ...app, deleted: true });
});
