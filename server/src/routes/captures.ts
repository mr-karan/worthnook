import { and, desc, eq, inArray, lt, or, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { CAPTURE_STATUSES, smsCaptures, transactions } from "../db/schema.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { learnCategory } from "../rules/learn.ts";
import { nowMs } from "../time.ts";
import { createTransaction } from "../transactions/mutations.ts";
import { SourceIdentityConflictError } from "../transactions/source_identity.ts";
import { stableSmsId, verifiedBankRef } from "../sms/matching.ts";
import { pairOwnTransfer } from "../transactions/own_transfers.ts";
import { captureView, parseCapture } from "./sms.ts";
import { nameField, originalAmountField, originalCurrencyField, readJson, registerContracts, textField, transactionDateField } from "./_fields.ts";
import { captureEnvelope, captureResponse, deletedResponse, ignoredSmsResponse, transactionEnvelope } from "./_responses.ts";
import { jsonError } from "../errors.ts";
import { CAPTURES_PAGE_MAX } from "../limits.ts";

export const capturesRouter = new Hono<AppEnv>();
const status = z.enum(CAPTURE_STATUSES);
const querySchema = z.strictObject({
  status: z.union([status, z.array(status)]).optional()
    .meta({ description: "Repeatable. Default pending and unreadable: the messages the server could not book.", type: "array", items: { type: "string", enum: status.options } }),
  transactionId: z.string().min(1).optional().describe("Only the capture linked to or confirmed as this transaction."),
  limit: z.string().regex(/^[1-9]\d*$/).optional().meta({ description: "Captures per page.", type: "integer", minimum: 1, maximum: CAPTURES_PAGE_MAX, default: 50 }),
  cursor: z.string().optional().describe("Opaque nextCursor from the previous page; send the same status filter with it."),
});
const confirmBody = z.strictObject({
  accountId: z.string().min(1), amountCents: z.number().int().safe(),
  date: transactionDateField,
  payeeName: nameField.optional(),
  categoryId: z.string().min(1).optional(),
  notes: textField.optional(),
  originalAmountCents: originalAmountField.optional(), originalCurrency: originalCurrencyField.optional(),
});
const reparseBody = z.strictObject({ parseHint: z.string().max(200) });
const cursorSchema = z.strictObject({ v: z.literal(1), createdAt: z.number().int().safe(), id: z.string().min(1) });
function captureRows(db: AppEnv["Variables"]["db"], predicates: SQL[], limit: number) {
  return db.select().from(smsCaptures).where(and(...predicates))
    .orderBy(desc(smsCaptures.createdAt), desc(smsCaptures.id)).limit(limit).all();
}

capturesRouter.get("/", (c) => {
  const raw = c.req.queries();
  const query = querySchema.parse(Object.fromEntries(Object.entries(raw).map(([key, values]) =>
    [key, key === "status" ? values : values.length === 1 ? values[0] : values])));
  const limit = query.limit ? Number(query.limit) : 50;
  if (!Number.isSafeInteger(limit) || limit > CAPTURES_PAGE_MAX) return jsonError(c, 400, "invalid_limit", `limit must be between 1 and ${CAPTURES_PAGE_MAX}`);
  let cursor: z.infer<typeof cursorSchema> | undefined;
  if (query.cursor !== undefined) {
    try {
      if (query.cursor.length === 0 || query.cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(query.cursor)) throw new Error();
      const bytes = Buffer.from(query.cursor, "base64url");
      if (bytes.toString("base64url") !== query.cursor) throw new Error();
      cursor = cursorSchema.parse(JSON.parse(bytes.toString("utf8")));
    } catch { return jsonError(c, 400, "invalid_cursor", "cursor is malformed"); }
  }
  const statuses = query.status === undefined ? ["pending", "unreadable"] as const
    : Array.isArray(query.status) ? query.status : [query.status];
  const predicates: SQL[] = [inArray(smsCaptures.status, [...statuses])];
  if (query.transactionId) predicates.push(eq(smsCaptures.transactionId, query.transactionId));
  if (cursor) predicates.push(or(
    lt(smsCaptures.createdAt, cursor.createdAt),
    and(eq(smsCaptures.createdAt, cursor.createdAt), lt(smsCaptures.id, cursor.id)),
  )!);
  const rows = captureRows(c.get("db"), predicates, limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last
    ? Buffer.from(JSON.stringify({ v: 1, createdAt: last.createdAt, id: last.id }), "utf8").toString("base64url")
    : null;
  return c.json({ captures: page.map(captureView), nextCursor });
});

capturesRouter.get("/:id", (c) => {
  const capture = c.get("db").select().from(smsCaptures).where(eq(smsCaptures.id, c.req.param("id"))).get();
  return capture ? c.json({ capture: captureView(capture) }) : jsonError(c, 404, "not_found", "Capture not found");
});

capturesRouter.post("/:id/confirm", async (c) => {
  const body = confirmBody.parse(await readJson(c));
  const db = c.get("db");
  const capture = db.select().from(smsCaptures).where(eq(smsCaptures.id, c.req.param("id"))).get();
  if (!capture) return jsonError(c, 404, "not_found", "Capture not found");
  if (capture.status !== "unreadable" && capture.status !== "pending") {
    return jsonError(c, 409, "capture_conflict", "Capture already linked to a transaction", { transactionId: capture.transactionId });
  }
  // A pending capture can still be added with explicit fields when AI is off.
  const at = nowMs();
  const parsedDraft = capture.draftJson === null ? null
    : z.object({ bankRef: z.string().nullable().optional(), selfTransfer: z.boolean().optional() }).parse(JSON.parse(capture.draftJson));
  const bankRef = parsedDraft?.bankRef ?? null;
  const originRef = stableSmsId(capture.sender, capture.body, { bankRef });
  try {
    const transaction = recordCommand(db, (tx) => {
      const created = createTransaction(db, {
        id: newId(), accountId: body.accountId, amountCents: body.amountCents,
        date: body.date, payeeName: body.payeeName ?? null,
        categoryId: body.categoryId ?? null, notes: body.notes ?? null,
        originalAmountCents: body.originalAmountCents ?? null, originalCurrency: body.originalCurrency ?? null,
        occurredAt: capture.receivedAt, cleared: true, origin: "sms", originRef,
        createdAt: at, updatedAt: at,
      }, new Set(Object.keys(body).filter((key) => ["accountId", "payeeName", "categoryId", "notes"].includes(key))));
      pairOwnTransfer(db, created.id, {
        bankRef: verifiedBankRef(capture.body, bankRef), text: capture.body, selfTransfer: parsedDraft?.selfTransfer === true,
      });
      tx.update(smsCaptures).set({ status: "confirmed", transactionId: created.id, updatedAt: at })
        .where(eq(smsCaptures.id, capture.id)).run();
      return tx.select().from(transactions).where(eq(transactions.id, created.id)).get()!;
    });
    if (body.categoryId) {
      learnCategory(db, {
        payeeName: transaction.payeeName,
        categoryId: transaction.categoryId,
      });
    }
    return c.json({ capture: captureView(db.select().from(smsCaptures).where(eq(smsCaptures.id, capture.id)).get()!), transaction }, 200);
  } catch (error) {
    if (!(error instanceof SourceIdentityConflictError)) throw error;
    const linked = recordCommand(db, (tx) => tx.update(smsCaptures).set({
      status: "linked", transactionId: error.transactionId, updatedAt: nowMs(),
    }).where(eq(smsCaptures.id, capture.id)).returning().get());
    return jsonError(c, 409, error.code, error.message, { transactionId: error.transactionId, capture: captureView(linked) });
  }
});

capturesRouter.post("/:id/dismiss", async (c) => {
  z.strictObject({}).parse(await readJson(c, true));
  const result = recordCommand(c.get("db"), (tx) => {
    const current = tx.select().from(smsCaptures).where(eq(smsCaptures.id, c.req.param("id"))).get();
    if (!current) return "missing";
    if (current.status === "confirmed" || current.status === "linked") return "conflict";
    tx.delete(smsCaptures).where(eq(smsCaptures.id, current.id)).run();
    return "deleted";
  });
  if (result === "missing") return jsonError(c, 404, "not_found", "Capture not found");
  if (result === "conflict") return jsonError(c, 409, "capture_linked", "Linked captures cannot be dismissed");
  return c.json({ deleted: true, id: c.req.param("id") });
});

capturesRouter.post("/:id/reparse", async (c) => {
  const { parseHint } = reparseBody.parse(await readJson(c));
  const db = c.get("db");
  const capture = db.select().from(smsCaptures).where(eq(smsCaptures.id, c.req.param("id"))).get();
  if (!capture) return jsonError(c, 404, "not_found", "Capture not found");
  if (capture.status === "confirmed" || capture.status === "linked") {
    return jsonError(c, 409, "capture_linked", "Linked captures cannot be reparsed");
  }
  // Keep the latest draft while the model reads the new hint, so an outage does not stop the person adding the message.
  const awaiting = recordCommand(db, (tx) => tx.update(smsCaptures).set({
    parseHint, updatedAt: nowMs(),
  }).where(eq(smsCaptures.id, capture.id)).returning().get());
  const parsed = await parseCapture(db, c.get("config"), awaiting, parseHint);
  if (!parsed) return c.json({ status: "not_a_txn", ignored: true });
  return c.json({ capture: captureView(parsed) },
    parsed === awaiting && (parsed.status === "pending" || parsed.status === "unreadable") ? 202 : 200);
});

registerContracts("/api/v1/captures", {
  "GET /": { summary: "List bank-message captures", query: querySchema,
    description: "The shared bank-message evidence, newest first, with keyset pagination. A capture is evidence, not a ledger row: a confirmed or linked capture names the row it booked or matched.",
    responses: { 200: z.object({ captures: z.array(captureResponse), nextCursor: z.string().nullable() }) },
    errors: { 400: { description: "limit is outside 1 to 200 or the cursor is malformed.", codes: ["invalid_limit", "invalid_cursor", "validation_failed"] } } },
  "GET /:id": { summary: "Get one capture", responses: { 200: captureEnvelope } },
  "POST /:id/confirm": { summary: "Add a message the server could not book", body: confirmBody,
    description: "Books the transaction with origin sms and cleared, and marks the capture confirmed, in one command. The body states the row; the draft is only a suggestion. If the account already holds this message's bank reference the capture is marked linked to that row instead and the response is a 409 naming it.",
    responses: { 200: captureEnvelope.extend({ transaction: transactionEnvelope.shape.transaction }) },
    errors: { 409: { description: "The capture is already linked or confirmed, or another row on the account holds this message's reference; capture shows the capture's new state.", codes: ["capture_conflict", "source_identity_conflict"], fields: { transactionId: z.string().nullable(), capture: captureResponse.optional() } } } },
  "POST /:id/dismiss": { summary: "Discard a capture", body: z.strictObject({}), optionalBody: true,
    description: "Deletes the capture: the message was not spending to record. A linked or confirmed capture cannot be dismissed.",
    responses: { 200: deletedResponse }, errors: { 409: { description: "The capture is linked or confirmed.", codes: ["conflict"] } } },
  "POST /:id/reparse": { summary: "Parse a capture again with a hint", body: reparseBody,
    description: "Stores parseHint and asks the model for a fresh draft with it as untrusted context, then books it like a new message. 202 means the model was unavailable and the previous draft stands; not_a_txn means the model judged the message not a transaction and the capture was deleted.",
    responses: { 200: z.union([captureEnvelope, ignoredSmsResponse]), 202: captureEnvelope },
    errors: { 409: { description: "The capture is linked or confirmed.", codes: ["conflict"] } } },
});
