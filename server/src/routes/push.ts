import { Hono } from "hono";
import { z } from "zod";

import { addDevice, deviceOf, isPushService, pushBody, pushKey, pushTo, removeDevice } from "../alerts/push.ts";
import type { AppEnv } from "../app.ts";
import { publicOrigin } from "../auth/origin.ts";
import { signedIn } from "../auth/sessions.ts";
import { DomainError } from "../errors.ts";
import { operation } from "./operation.ts";

// Each person turns notifications on for the device they hold. Agents cannot: this needs a sign-in.
export const pushRouter = new Hono<AppEnv>();

pushRouter.use("*", async (c, next) => {
  if (c.get("config").demo) throw new DomainError("The demo sends no notifications.", 403, "demo");
  await next();
});

const point = z.string().regex(/^[\w-]{87}$/).refine(value => Buffer.from(value, "base64url")[0] === 4, "Not a P-256 key.");

operation(pushRouter, "GET", "/", "get_push", "Get the key a browser needs to subscribe, and the address already used for this session.", null, c => {
  const { id } = signedIn(c);
  const db = c.get("db");
  return c.json({ publicKey: pushKey(db), endpoint: deviceOf(db, id)?.endpoint ?? null });
});

operation(pushRouter, "PUT", "/", "add_push_device", "Send notifications to this browser while it stays signed in.",
  z.strictObject({
    endpoint: z.url().max(2000).refine(isPushService, "This browser's push service is not supported."),
    p256dh: point, auth: z.string().regex(/^[\w-]{22}$/),
  }), (c, body) => {
    addDevice(c.get("db"), { ...body, sessionId: signedIn(c).id, origin: publicOrigin(c).origin });
    return c.json({ added: true });
  });

operation(pushRouter, "POST", "/test", "test_push", "Send a test notification to this browser.", z.strictObject({}), async c => {
  const db = c.get("db");
  const device = deviceOf(db, signedIn(c).id);
  if (!device) throw new DomainError("Notifications are off on this device.", 409, "push_off");
  const error = await pushTo(db, device, pushBody("Notifications are on for this device.", `${device.origin}/app/settings#alerts`))
    .then(() => null, (reason: Error) => reason.message);
  return c.json({ error });
}, { optionalBody: true });

operation(pushRouter, "DELETE", "/", "remove_push_device", "Stop notifications to this browser.", null, c => {
  const { id } = signedIn(c);
  removeDevice(c.get("db"), device => device.sessionId === id);
  return c.json({ deleted: true });
});
