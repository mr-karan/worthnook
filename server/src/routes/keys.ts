import { Hono, type Context } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { createKey, listKeys, revokeKey } from "../auth/keys.ts";
import { holdsScope } from "../auth/middleware.ts";
import { scopeField, scopeListField } from "../auth/scopes.ts";
import { MAX_API_KEY_DAYS, MAX_API_KEY_NAME_LENGTH, type WebAuth } from "../auth/sessions.ts";
import { DomainError, jsonError } from "../errors.ts";
import { readJson, registerContracts, createdJson } from "./_fields.ts";

// A key belongs to the requesting user and acts as them, so no field names an owner. A logged-in person or
// a write-scope key may call these; a keyless request to an open server acts as no user and cannot.
export const keysRouter = new Hono<AppEnv>();

export const createKeySchema = z.strictObject({
  name: z.string().trim().min(1).max(MAX_API_KEY_NAME_LENGTH),
  scopes: scopeListField,
  expiresInDays: z.number().int().min(1).max(MAX_API_KEY_DAYS).optional(),
});

// Never the secret or its hash: the secret leaves only in the create response.
const keyResponse = z.strictObject({
  id: z.string(),
  name: z.string(),
  scopes: z.array(scopeField),
  createdAt: z.number().int(),
  lastUsedAt: z.number().int().nullable(),
  expiresAt: z.number().int().nullable(),
  revoked: z.boolean(),
});
const listResponse = z.strictObject({ keys: z.array(keyResponse) });
const createdResponse = z.strictObject({ key: keyResponse, secret: z.string().startsWith("wn_") });
const revokedResponse = z.strictObject({ key: keyResponse });

function requestingUser(c: Context<AppEnv>): { userId: string; web: WebAuth } {
  const web = c.get("web");
  if (!web) throw new DomainError("API keys are not available on this server.", 503, "keys_unavailable");
  const userId = c.get("userId");
  if (userId === null) {
    throw new DomainError(
      "An API key belongs to a user. Log in, or use an API key that belongs to a user.",
      403,
      "user_required",
    );
  }
  return { userId, web };
}

keysRouter.get("/", (c) => {
  const { userId } = requestingUser(c);
  return c.json({ keys: listKeys(c.get("db"), userId) } satisfies z.input<typeof listResponse>);
});

keysRouter.post("/", async (c) => {
  const body = createKeySchema.parse(await readJson(c));
  const { userId, web } = requestingUser(c);
  // A key cannot give more than its maker holds, so a write key without
  // read cannot mint a key that reads.
  const missing = body.scopes.find((scope) => !holdsScope(c, scope));
  if (missing !== undefined) {
    return jsonError(c, 403, "insufficient_scope", `This API key lacks the ${missing} scope, so it cannot give it to a new key.`, { requiredScope: missing });
  }
  const created = await createKey(web, userId, body);
  return createdJson(c, `/api/v1/keys/${created.key.id}`, created satisfies z.input<typeof createdResponse>);
});

keysRouter.delete("/:id", async (c) => {
  const { userId, web } = requestingUser(c);
  const key = await revokeKey(web, c.get("db"), userId, c.req.param("id"));
  if (!key) return jsonError(c, 404, "not_found", "Not found");
  return c.json({ key } satisfies z.input<typeof revokedResponse>);
});

registerContracts("/api/v1/keys", {
  "GET /": { responses: { 200: listResponse } },
  "POST /": { body: createKeySchema, responses: { 201: createdResponse } },
  "DELETE /:id": { summary: "Revoke one of your API keys",
    description: "The key stops working at once and stays listed as revoked. Another user's key is a 404.",
    responses: { 200: revokedResponse } },
});
