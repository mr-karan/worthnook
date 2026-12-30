import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { createBill, deleteBill, listBills, markBillPaid, skipBill, updateBill } from "../bills/bills.ts";
import { computeBillsSummary } from "../bills/summary.ts";
import { RECURRENCE_CADENCES } from "../db/schema.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { createdJson, monthField, moneyField, nameField, textField, transactionDateField, ymdField } from "./_fields.ts";
import { operation } from "./operation.ts";

const nonZeroMoney = moneyField.refine((value) => value !== 0, "must not be zero");

const fields = {
  name: nameField,
  payeeName: nameField.nullable(),
  accountId: z.string().min(1),
  categoryId: z.string().min(1).nullable(),
  // Signed like a transaction: a bill is negative.
  amountCents: nonZeroMoney,
  cadence: z.enum(RECURRENCE_CADENCES),
  nextDueDate: ymdField,
  endDate: ymdField.nullable().describe("No payment falls due after this date. Null for no end."),
  anchorDay: z.number().int().min(1).max(31).nullable(),
  autopay: z.boolean(),
  remindDaysBefore: z.number().int().min(0).max(30),
  active: z.boolean(),
  notes: textField.nullable(),
};

const reply = z.object({ bills: z.array(z.object({
  id: z.string(), ...fields, amountCents: z.int(), nextDueDate: z.string(), endDate: z.string().nullable(), name: z.string(), payeeName: z.string().nullable(), notes: z.string().nullable(),
  accountName: z.string(), categoryName: z.string().nullable(), createdAt: z.int(), updatedAt: z.int(),
})) });

export const createSchema = z.strictObject({
  ...fields,
  payeeName: fields.payeeName.default(null),
  categoryId: fields.categoryId.default(null),
  endDate: fields.endDate.default(null),
  anchorDay: fields.anchorDay.optional(),
  autopay: fields.autopay.default(false),
  remindDaysBefore: fields.remindDaysBefore.default(2),
  active: fields.active.default(true),
  notes: fields.notes.default(null),
});
const patchSchema = z.strictObject(fields).partial();

const markPaidSchema = z.union([
  z.strictObject({ transactionId: z.string().min(1), dueDate: ymdField.optional() }),
  z.strictObject({
    id: z.uuid().optional(),
    dueDate: ymdField.optional(),
    date: transactionDateField.optional(),
    amountCents: nonZeroMoney.optional(),
    accountId: z.string().min(1).optional(),
    notes: textField.nullable().optional(),
  }),
]);

// Agents must identify the observed occurrence, and a retry must identify the same payment.
const agentPayment = z.union([
  markPaidSchema.options[0].required({ dueDate: true }),
  markPaidSchema.options[1].required({ id: true, dueDate: true }),
]);

const summaryQuery = z.strictObject({ month: monthField.optional() });

export const billsRouter = new Hono<AppEnv>();

operation(billsRouter, "GET", "/", "list_bills",
  "List bill schedules, including inactive schedules.", null, (c) => c.json({ bills: listBills(c.get("db")) }), { reply });

// Registered before /:id routes so "summary" is never read as an id.
operation(billsRouter, "GET", "/summary", "bills_summary",
  "Get outstanding dates, possible payment links, paid amounts, coverage and reminders.", summaryQuery, (c, { month }) => {
  const db = c.get("db");
  const today = householdToday(db);
  return c.json(computeBillsSummary(db, month ?? monthContaining(today, salaryDay(db)), today));
});

operation(billsRouter, "POST", "/", "create_bill",
  "Schedule a bill. Use negative minor units for payments.", createSchema, (c, input) => {
  const bill = createBill(c.get("db"), input);
  return createdJson(c, `/api/v1/bills/${bill.id}`, { bill });
});

operation(billsRouter, "PATCH", "/:id", "update_bill",
  "Edit, pause or resume a bill schedule. endDate stops it after a date.", patchSchema, (c, patch) => {
  return c.json({ bill: updateBill(c.get("db"), c.req.param("id"), patch) });
});

operation(billsRouter, "DELETE", "/:id", "delete_bill",
  "Remove a schedule and keep its historical transactions.", null, (c) => {
  const id = c.req.param("id");
  deleteBill(c.get("db"), id);
  return c.json({ deleted: true, id });
});

/** 201 when it books a new payment; 200 when it links a stored row or a retry finds the payment already booked. */
operation(billsRouter, "POST", "/:id/mark-paid", "mark_bill_paid",
  "Pay the oldest open date from bills_summary. Send dueDate and either a paymentOptions transactionId or a fresh id (reuse on retry).", markPaidSchema, (c, body) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const result = markBillPaid(db, id, "transactionId" in body
    ? { kind: "link", ...body }
    : { kind: "book", ...body, date: body.date ?? householdToday(db) });
  const payload = { bill: result.bill, transaction: result.transaction, changeId: result.changeId };
  return result.created ? createdJson(c, `/api/v1/transactions/${result.transaction.id}`, payload) : c.json(payload);
}, { optionalBody: true, agentBody: agentPayment });

operation(billsRouter, "POST", "/:id/skip", "skip_bill",
  "Skip the oldest open date of a bill without a payment, and move it to the next one. Send the dueDate from bills_summary. A one-off, or a bill's last payment, ends the bill.",
  z.strictObject({ dueDate: ymdField }), (c, { dueDate }) => c.json(skipBill(c.get("db"), c.req.param("id"), dueDate)));
