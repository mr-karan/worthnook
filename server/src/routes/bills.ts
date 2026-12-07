import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { createBill, deleteBill, listBills, markBillPaid, updateBill } from "../bills/bills.ts";
import { computeBillsSummary } from "../bills/summary.ts";
import { RECURRENCE_CADENCES } from "../db/schema.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { createdJson, monthField, moneyField, nameField, readJson, textField, transactionDateField, ymdField } from "./_fields.ts";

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
  anchorDay: z.number().int().min(1).max(31).nullable(),
  autopay: z.boolean(),
  remindDaysBefore: z.number().int().min(0).max(30),
  active: z.boolean(),
  notes: textField.nullable(),
};

const createSchema = z.strictObject({
  ...fields,
  payeeName: fields.payeeName.default(null),
  categoryId: fields.categoryId.default(null),
  anchorDay: fields.anchorDay.optional(),
  autopay: fields.autopay.default(false),
  remindDaysBefore: fields.remindDaysBefore.default(2),
  active: fields.active.default(true),
  notes: fields.notes.default(null),
});
const patchSchema = z.strictObject(fields).partial();

// A link names a stored row, so the fields that describe a new one cannot ride along.
const markPaidSchema = z.strictObject({
  transactionId: z.string().min(1).optional(),
  // Retry key: resending the same id returns the payment it booked.
  id: z.uuid().optional(),
  date: transactionDateField.optional(),
  amountCents: nonZeroMoney.optional(),
  accountId: z.string().min(1).optional(),
  notes: textField.nullable().optional(),
}).refine(
  (body) => body.transactionId === undefined || Object.keys(body).length === 1,
  "transactionId links a stored row and takes no other field",
);

const summaryQuery = z.strictObject({ month: monthField.optional() });

export const billsRouter = new Hono<AppEnv>();

billsRouter.get("/", (c) => c.json({ bills: listBills(c.get("db")) }));

// Registered before /:id routes so "summary" is never read as an id.
billsRouter.get("/summary", (c) => {
  const db = c.get("db");
  const { month } = summaryQuery.parse(c.req.query());
  const today = householdToday(db);
  return c.json(computeBillsSummary(db, month ?? monthContaining(today, salaryDay(db)), today));
});

billsRouter.post("/", async (c) => {
  const bill = createBill(c.get("db"), createSchema.parse(await readJson(c)));
  return createdJson(c, `/api/v1/bills/${bill.id}`, { bill });
});

billsRouter.patch("/:id", async (c) => {
  const patch = patchSchema.parse(await readJson(c));
  return c.json({ bill: updateBill(c.get("db"), c.req.param("id"), patch) });
});

billsRouter.delete("/:id", (c) => {
  const id = c.req.param("id");
  deleteBill(c.get("db"), id);
  return c.json({ deleted: true, id });
});

/** 201 when it books a new payment; 200 when it links a stored row or a retry finds the payment already booked. */
billsRouter.post("/:id/mark-paid", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const body = markPaidSchema.parse(await readJson(c, true));
  const { transactionId, ...book } = body;
  const result = transactionId === undefined
    ? markBillPaid(db, id, { kind: "book", ...book, date: book.date ?? householdToday(db) })
    : markBillPaid(db, id, { kind: "link", transactionId });
  const payload = { bill: result.bill, transaction: result.transaction };
  return result.created ? createdJson(c, `/api/v1/transactions/${result.transaction.id}`, payload) : c.json(payload);
});
