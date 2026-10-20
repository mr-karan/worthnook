import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { cardCycles, type CardCyclesResponse } from "../reports/card_cycles.ts";
import { isValidYmd, todayInTimezone } from "../time.ts";
import { registerContracts } from "./_fields.ts";

const cardCyclesQuery = z.strictObject({ asOf: z.string().optional() });

const ymd = z.string();
const bounds = z.object({ startDate: ymd, endDate: ymd });
export const cardCyclesResponse = z.object({
  asOf: ymd,
  costsSince: ymd,
  cards: z.array(z.object({
    accountId: z.string(),
    name: z.string(),
    statementDay: z.number().int(),
    paymentDueDay: z.number().int().nullable(),
    currentCycle: bounds,
    cycles: z.array(bounds.extend({ spendingCents: z.number().int(), current: z.boolean() })),
    lastStatement: z.object({
      statementDate: ymd,
      dueDate: ymd.nullable(),
      paymentCents: z.number().int(),
      status: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("paid") }),
        z.object({ kind: z.literal("due"), daysLeft: z.number().int() }),
        z.object({ kind: z.literal("overdue"), daysOverdue: z.number().int() }),
        z.object({ kind: z.literal("no_due_day") }),
      ]),
    }),
    costsYearToDateCents: z.number().int(),
  })),
  unconfigured: z.array(z.object({ accountId: z.string(), name: z.string() })),
  frozen: z.array(z.object({
    accountId: z.string(),
    name: z.string(),
    since: ymd,
    newCharges: z.object({ count: z.number().int(), cents: z.number().int(), latestDate: ymd.nullable() }),
  })),
});

export const reportsCardCyclesRouter = new Hono<AppEnv>();

/** Net spending per statement cycle and whether the last statement is paid. `periodFlows()` scoped to the card, so card payments and transfers never count. */
reportsCardCyclesRouter.get("/", (c) => {
  const query = cardCyclesQuery.parse(c.req.query());
  const asOf = query.asOf ?? todayInTimezone(c.get("config").timezone);
  if (!isValidYmd(asOf)) throw new DomainError("asOf must be a valid YYYY-MM-DD date", 400, "invalid_period");
  return c.json(cardCycles(c.get("db"), asOf) satisfies CardCyclesResponse);
});

registerContracts("/api/v1/reports/card-cycles", {
  "GET /": { summary: "Read credit card billing cycles", query: cardCyclesQuery,
    description: "Net spending per statement cycle for each card with a statement day, and whether the last statement is paid, due or overdue as of asOf (default today). Card payments and other transfers never count as spending. unconfigured lists cards with no statement day. costsYearToDateCents is the interest and fees the card charged from costsSince (1 January of asOf's year) through asOf, as /reports/card-costs counts them. frozen lists every open card with a frozenSince date and the purchases booked on it from that date through asOf, in plan currency; EMI, interest and fee rows do not count.",
    errors: { 400: { description: "asOf is not a valid date.", codes: ["invalid_period", "validation_failed"] } },
    responses: { 200: cardCyclesResponse } },
});
