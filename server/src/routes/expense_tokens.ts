import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { EXPENSE_ENDPOINT, expenseTokenFields, issueExpenseToken } from "../auth/expense_tokens.ts";
import { publicOrigin } from "../auth/origin.ts";
import { accounts, expenseTokens, users } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";
import { addedToday, undoAccess } from "../transactions/agent_expenses.ts";
import { clearRestorePause, withRestorePause } from "../server_settings.ts";
import { createdJson, nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

/** Mounted under /tokens, so only an owner's session reaches it. */
export const expenseTokensRouter = new Hono<AppEnv>();
const missing = () => new DomainError("Token not found.", 404, "token_not_found");

const accountIds = z.array(z.string().min(1)).min(1).max(100).refine(ids => new Set(ids).size === ids.length, "Name each account once.")
  .describe("The accounts it may use. It uses the first when the agent names none.");
const maxAmountCents = z.int().min(1).describe("The largest single expense it may add, in minor units");

function checkAccounts(db: DbOrTx, ids: string[] | undefined) {
  if (ids && db.select({ id: accounts.id }).from(accounts).where(and(inArray(accounts.id, ids), eq(accounts.archived, false))).all().length !== ids.length) {
    throw new DomainError("Choose accounts that exist and are not archived.", 400, "account_not_found");
  }
}

operation(expenseTokensRouter, "GET", "/", "list_expense_tokens", "List the tokens that can only add expenses, without credentials.", null, c => {
  const db = c.get("db");
  const tokens = db.select({ ...expenseTokenFields, person: users.name }).from(expenseTokens)
    .innerJoin(users, eq(users.id, expenseTokens.userId)).orderBy(expenseTokens.createdAt).all();
  return c.json({ tokens: withRestorePause(db, tokens).map(({ tries: _, triesOn: __, ...token }) => ({ ...token, addedToday: addedToday(db, token.id) })) });
});

operation(expenseTokensRouter, "POST", "/", "create_expense_token", "Issue a token that can only add expenses. Store the returned secret now.",
  z.strictObject({
    name: nameField, userId: z.string().min(1).describe("The household member it acts for"), accountIds, maxAmountCents,
    expiresAt: z.int().refine(t => t > Date.now(), "Choose a future expiry in epoch milliseconds.").nullish(),
  }), (c, input) => {
    const db = c.get("db");
    checkAccounts(db, input.accountIds);
    if (!db.select({ id: users.id }).from(users).where(and(eq(users.id, input.userId), eq(users.disabled, false))).get()) {
      throw new DomainError("Choose someone in the household.", 400, "user_not_found");
    }
    const { token, metadata } = issueExpenseToken(db, input);
    const url = new URL(EXPENSE_ENDPOINT, publicOrigin(c)).href;
    const config = { mcpServers: { worthnook: { type: "http", url, headers: { Authorization: "Bearer " + token } } } };
    c.header("Cache-Control", "no-store");
    return createdJson(c, "/api/v1/tokens/expenses/" + metadata.id, { ...metadata, token, config });
  });

operation(expenseTokensRouter, "PATCH", "/:id", "update_expense_token", "Rename, pause or resume the token, or change its accounts or largest expense.",
  z.strictObject({ name: nameField.optional(), paused: z.boolean().optional(), accountIds: accountIds.optional(), maxAmountCents: maxAmountCents.optional() })
    .refine(input => Object.keys(input).length > 0, "Supply something to change."), (c, patch) => {
    const db = c.get("db");
    checkAccounts(db, patch.accountIds);
    const row = db.update(expenseTokens).set(patch).where(eq(expenseTokens.id, c.req.param("id"))).returning(expenseTokenFields).get();
    if (!row) throw missing();
    if (patch.paused !== undefined) clearRestorePause(db, row.id);
    return c.json(row);
  });

operation(expenseTokensRouter, "DELETE", "/:id", "revoke_expense_token", "Permanently revoke the token. The expenses it added stay.", null, c => {
  const row = c.get("db").delete(expenseTokens).where(eq(expenseTokens.id, c.req.param("id"))).returning({ id: expenseTokens.id }).get();
  if (!row) throw missing();
  return c.json({ ...row, deleted: true });
});

operation(expenseTokensRouter, "POST", "/:id/undo", "undo_expense_token",
  "Take back every expense the token added, in one change. Expenses somebody has changed since stay, and are listed in kept.", null, c => {
  const db = c.get("db");
  const id = c.req.param("id");
  if (!db.select({ id: expenseTokens.id }).from(expenseTokens).where(eq(expenseTokens.id, id)).get()) throw missing();
  return c.json(undoAccess(db, id));
});
