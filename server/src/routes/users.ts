import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { findUser, listUsers } from "../auth/users.ts";
import { jsonError } from "../errors.ts";
import { currencyList } from "../ledger/currencies.ts";
import { registerContracts } from "./_fields.ts";

export const userResponse = z.strictObject({ id: z.string(), name: z.string(), username: z.string() });

const MAX_DISPLAY_NAME_LENGTH = 64;

export const displayNameField = z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH)
  .refine((name) => !/\p{Cc}/u.test(name), "must not contain control characters");

const usersResponse = z.strictObject({
  users: z.array(userResponse),
  currencyCode: z.string().describe("The plan currency: the one currency of every total, envelope and report."),
  minorDigits: z.number().int().describe("Decimal scale of the plan currency."),
  currencies: z.array(z.strictObject({ code: z.string(), minorDigits: z.number().int() }))
    .describe("Every currency the ledger knows, plan currency first, with its frozen decimal scale. Clients take digits from here, never from Intl."),
  timezone: z.string(), aiEnabled: z.boolean(),
  voiceEnabled: z.boolean().describe("True when POST /api/v1/ai/transcribe and the Quick Entry parser can both run."),
});

// Oldest first, with the household settings every client reads at start. User ids for `capturedBy` and owners come from here.
export const usersRouter = new Hono<AppEnv>();

usersRouter.get("/", (c) => {
  const config = c.get("config");
  return c.json({
    users: listUsers(c.get("db")),
    currencyCode: config.defaultCurrency,
    minorDigits: config.currencyMinorDigits,
    currencies: currencyList(c.get("db"), { code: config.defaultCurrency, minorDigits: config.currencyMinorDigits }),
    timezone: config.timezone,
    aiEnabled: config.ai.enabled,
    voiceEnabled: config.ai.enabled && Boolean(config.transcribe),
  } satisfies z.input<typeof usersResponse>);
});

// Who this request acts as: the session's user or the API key's owner. A phone
// or an agent learns its own user from its key here, so it never picks one.
usersRouter.get("/me", (c) => {
  const userId = c.get("userId");
  const user = userId === null ? undefined : findUser(c.get("db"), userId);
  // Every key and session belongs to a user, so only a keyless request to an open server lands here.
  if (!user) return jsonError(c, 401, "unauthorized", "Not logged in.");
  return c.json({ user } satisfies z.input<typeof meResponse>);
});

const meResponse = z.strictObject({ user: userResponse });

registerContracts("/api/v1/users", {
  "GET /": { summary: "Read household users and settings",
    description: "Lists user IDs and display names for reviewer and account-owner fields, plus household currency precision, timezone, and whether AI parsing and voice notes are available.",
    responses: { 200: usersResponse } },
  "GET /me": { summary: "Read the user for this credential",
    description: "Returns the user who owns the session or API key. A request with no session or key is 401.",
    responses: { 200: meResponse },
    errors: { 401: { description: "No session and no API key.", codes: ["unauthorized"] } } },
});
