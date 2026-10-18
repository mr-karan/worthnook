import { and, gte, lt, lte, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { transactions } from "../db/schema.ts";
import { periodFlows } from "../repos/overview.ts";
import { isValidYmd } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";
import { assertDateWindow, registerContracts } from "./_fields.ts";

const merchantsQuery = z.strictObject({ startDate: z.string(), endDate: z.string() });

const TOP_MERCHANTS = 10;

function validDate(value: string, name: string): string {
  if (!isValidYmd(value)) throw new DomainError(`${name} must be a valid YYYY-MM-DD date`, 400, "invalid_period");
  return value;
}

export const reportsMerchantsRouter = new Hono<AppEnv>();

/** Spending by payee text, from the `periodFlows()` predicate, so top rows plus "Other merchants" minus net credits re-sum to `spendingCents`. A payee whose refunds cover its charges is a net credit and takes no share. */
reportsMerchantsRouter.get("/", (c) => {
  const query = merchantsQuery.parse(c.req.query());
  const startDate = validDate(query.startDate, "startDate");
  const endDate = validDate(query.endDate, "endDate");
  assertDateWindow(startDate, endDate);
  const db = c.get("db");
  const spending = activityMetricPredicate("spending");
  const { flows } = periodFlows(db, startDate, endDate);
  const rows = db.select({
    payeeName: transactions.payeeName,
    spendingCents: sql<number>`-sum(${transactions.planAmountCents})`,
    count: sql<number>`count(*)`,
  }).from(transactions).where(and(gte(transactions.date, startDate), lte(transactions.date, endDate), spending))
    .groupBy(transactions.payeeName)
    .orderBy(sql`-sum(${transactions.planAmountCents}) desc`, transactions.payeeName).all();
  // Payees seen before the window; the list is bounded by distinct payees.
  const seenBefore = new Set(db.selectDistinct({ payeeName: transactions.payeeName }).from(transactions)
    .where(and(lt(transactions.date, startDate), spending)).all().map((row) => row.payeeName));
  const isNew = (payeeName: string | null) => !seenBefore.has(payeeName);

  const charged = rows.filter((row) => row.spendingCents > 0);
  const merchantSpendingCents = charged.reduce((total, row) => total + row.spendingCents, 0);
  const share = (cents: number) => merchantSpendingCents === 0 ? 0 : cents / merchantSpendingCents;
  const rest = charged.slice(TOP_MERCHANTS);
  const otherCents = rest.reduce((total, row) => total + row.spendingCents, 0);
  return c.json({
    startDate,
    endDate,
    spendingCents: flows.spendingCents,
    merchantSpendingCents,
    merchants: charged.slice(0, TOP_MERCHANTS).map((row) => ({
      ...row, share: share(row.spendingCents), isNew: isNew(row.payeeName),
    })),
    otherMerchants: {
      spendingCents: otherCents,
      count: rest.reduce((total, row) => total + row.count, 0),
      payeeCount: rest.length,
      newPayeeCount: rest.filter((row) => isNew(row.payeeName)).length,
      share: share(otherCents),
    },
    netCredits: rows.filter((row) => row.spendingCents <= 0).map((row) => ({
      payeeName: row.payeeName, creditCents: -row.spendingCents, count: row.count, isNew: isNew(row.payeeName),
    })),
  });
});

registerContracts("/api/v1/reports/merchants", {
  "GET /": { summary: "Rank period spending by merchant", query: merchantsQuery,
    description: "Returns the top merchants, other merchants and net credits for the selected period. The inclusive date window can span at most 731 days.",
    errors: { 400: { description: "Dates are invalid, reversed, or the inclusive window exceeds 731 days.", codes: ["invalid_period", "validation_failed"] } },
    responses: { 200: z.object({
    startDate: z.string(), endDate: z.string(), spendingCents: z.number().int(), merchantSpendingCents: z.number().int(),
    merchants: z.array(z.object({
      payeeName: z.string().nullable(), spendingCents: z.number().int(), count: z.number().int(),
      share: z.number(), isNew: z.boolean(),
    })),
    otherMerchants: z.object({
      spendingCents: z.number().int(), count: z.number().int(), payeeCount: z.number().int(),
      newPayeeCount: z.number().int(), share: z.number(),
    }),
    netCredits: z.array(z.object({
      payeeName: z.string().nullable(), creditCents: z.number().int(), count: z.number().int(), isNew: z.boolean(),
    })),
  }) } },
});
