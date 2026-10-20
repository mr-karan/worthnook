import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { cardCosts, type CardCostsReport } from "../reports/card_costs.ts";
import { CARD_COST_KINDS } from "../transactions/card_charges.ts";
import { assertDateWindow, registerContracts, reportDate } from "./_fields.ts";

const cardCostsQuery = z.strictObject({ startDate: z.string(), endDate: z.string() });

const cents = z.number().int();
const totals = {
  byKind: z.object(Object.fromEntries(CARD_COST_KINDS.map((kind) => [kind, cents])) as Record<typeof CARD_COST_KINDS[number], typeof cents>),
  totalCents: cents,
};
export const cardCostsResponse = z.object({
  startDate: z.string(),
  endDate: z.string(),
  ...totals,
  months: z.array(z.object({ month: z.string(), ...totals })),
  cards: z.array(z.object({ accountId: z.string(), name: z.string(), ...totals })),
});

export const reportsCardCostsRouter = new Hono<AppEnv>();

reportsCardCostsRouter.get("/", (c) => {
  cardCostsQuery.parse(c.req.query());
  const startDate = reportDate(c.req.query("startDate"), "startDate");
  const endDate = reportDate(c.req.query("endDate"), "endDate");
  assertDateWindow(startDate, endDate);
  return c.json(cardCosts(c.get("db"), startDate, endDate) satisfies CardCostsReport);
});

registerContracts("/api/v1/reports/card-costs", {
  "GET /": { summary: "Read the cost of card credit", query: cardCostsQuery,
    description: "What the cards charged from startDate to endDate: interest and finance charges, late fees, forex markup and DCC, annual and membership fees, EMI processing fees and the GST on them. Read from each card row's narration and payee, in plan currency, per calendar month and per card. A reversal reduces its kind. EMI principal is not a cost.",
    errors: { 400: { description: "A date is missing or invalid, or the window is reversed or too long.", codes: ["invalid_period", "validation_failed"] } },
    responses: { 200: cardCostsResponse } },
});
