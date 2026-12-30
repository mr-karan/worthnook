import { publicOrigin } from "../auth/origin.ts";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { issueToken, tokenFields } from "../auth/tokens.ts";
import { REVIEW_ENDPOINT } from "../auth/sessions.ts";
import { apiTokens } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { clearRestorePause, withRestorePause } from "../server_settings.ts";
import { createdJson, nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

export const tokensRouter = new Hono<AppEnv>();
const missing = () => new DomainError("Token not found.", 404, "token_not_found");

operation(tokensRouter, "GET", "/", "list_tokens", "List agent tokens without credentials.", null, c =>
  c.json({ tokens: withRestorePause(c.get("db"), c.get("db").select(tokenFields).from(apiTokens).orderBy(apiTokens.createdAt).all()) }));

operation(tokensRouter, "POST", "/", "create_token", "Issue a scoped API token. Store the returned secret now.",
  z.strictObject({
    name: nameField, scope: z.enum(["full", "read-only"]),
    expiresAt: z.int().refine(t => t > Date.now(), "Choose a future expiry in epoch milliseconds.").nullish(),
  }), (c, input) => {
    const url = new URL(input.scope === "full" ? "/api/v1/mcp" : REVIEW_ENDPOINT, publicOrigin(c)).href;
    const { token, metadata } = issueToken(c.get("db"), input);
    const config = { mcpServers: { worthnook: { type: "http", url, headers: { Authorization: "Bearer " + token } } } };
    c.header("Cache-Control", "no-store");
    return createdJson(c, "/api/v1/tokens/" + metadata.id, { ...metadata, token, config });
  });

operation(tokensRouter, "PATCH", "/:id", "update_token", "Rename, pause or resume an API token.",
  z.strictObject({ name: nameField.optional(), paused: z.boolean().optional() })
    .refine(input => Object.keys(input).length > 0, "Supply name or paused."), (c, patch) => {
    const row = c.get("db").update(apiTokens).set(patch).where(eq(apiTokens.id, c.req.param("id"))).returning(tokenFields).get();
    if (!row) throw missing();
    if (patch.paused !== undefined) clearRestorePause(c.get("db"), row.id);
    return c.json(row);
  });

operation(tokensRouter, "DELETE", "/:id", "revoke_token", "Permanently revoke an API token.", null, c => {
  const row = c.get("db").delete(apiTokens).where(eq(apiTokens.id, c.req.param("id"))).returning({ id: apiTokens.id }).get();
  if (!row) throw missing();
  return c.json({ ...row, deleted: true });
});
