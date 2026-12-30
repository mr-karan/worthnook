import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { addExpense, EXPENSE_NOTE_MAX_CHARS, expenseChoices, undoExpense } from "../transactions/agent_expenses.ts";
import { nameField, tagsField, ymdField } from "./_fields.ts";
import { operation } from "./operation.ts";

/** What an expense token can do, and nothing else can: its limits and its undo need to know which token is asking. */
export const expensesRouter = new Hono<AppEnv>();

function access(c: Context<AppEnv>) {
  const token = c.get("expenseToken");
  if (!token) throw new DomainError("Use a token that can only add expenses. To log a purchase with other access, use create_transaction.", 403, "expense_token_required");
  return token;
}

operation(expensesRouter, "GET", "/choices", "expense_choices",
  "List the accounts, spending categories and tags you may use, with today's date and the currency.", null, c => c.json(expenseChoices(c.get("db"), access(c))));

operation(expensesRouter, "POST", "/", "add_expense",
  "Log one expense. Read the summary back to the person. If the answer is already_logged, ask them before you send it again.",
  z.strictObject({
    amountCents: z.int().min(1).describe("What was spent, positive and in minor units. minorDigits from expense_choices says how many decimals: with 2, 450 is 45000; with 3, 450000; with 0, 450"),
    payee: nameField.describe("The shop or person paid"),
    account: z.string().min(1).optional().describe("Name or ID from expense_choices. Leave it out for the usual account."),
    category: z.string().min(1).optional().describe("Name or ID from expense_choices. Leave it out to use the one last used for this payee."),
    date: ymdField.optional().describe("The day it was paid, YYYY-MM-DD. Leave it out for today."),
    note: z.string().trim().max(EXPENSE_NOTE_MAX_CHARS).optional(),
    tags: tagsField.optional().describe("Only tags from expense_choices"),
    another: z.boolean().optional().describe("Set to true only after the person says it is one more expense of the same amount"),
  }), (c, input) => c.json(addExpense(c.get("db"), access(c), input)));

operation(expensesRouter, "DELETE", "/:id", "undo_expense",
  "Take back an expense you added in the last 7 days. To correct one, undo it and add it again.", null, c => c.json(undoExpense(c.get("db"), access(c), c.req.param("id"))));
