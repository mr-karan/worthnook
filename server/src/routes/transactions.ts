import { eq, inArray } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { transactionRevision } from "../transactions/revision.ts";
import { TRANSACTION_ORIGINS, accounts, transactions, type Transaction } from "../db/schema.ts";
import { newId, recordCommand, type DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { suggestCategory } from "../transactions/category_suggester.ts";
import {
  createTransaction,
  deleteTransactionCore,
  patchTransaction,
  type DeleteCoreResult,
} from "../transactions/mutations.ts";
import { cardPaymentHint, convertToTransfer } from "../transactions/card_payments.ts";
import { openTransactionCsv } from "../transactions/export_csv.ts";
import { searchTransactions, type TransactionSearchParams } from "../transactions/search.ts";
import { attachEditableFields } from "../transactions/editable.ts";
import { attachTransactionTags, setTransactionTags } from "../transactions/tags.ts";
import { createTransferPair } from "../transactions/transfers.ts";
import { ACTIVITY_METRICS } from "../transactions/activity_metrics.ts";
import { booleanParam, forceFlag, nameField, originalAmountField, originalCurrencyField, queryParam, readJson, registerContracts, repeatedParam, textField, withoutForce, transactionDateField, createdJson } from "./_fields.ts";
import { deletedResponse, revisedTransactionEnvelope, searchResponse, transactionEnvelope, transactionResponse, cardPaymentHintResponse } from "./_responses.ts";
import { jsonError, outcomeError } from "../errors.ts";

const createSchema = z.strictObject({
  id: z.string().min(1).optional(),
  accountId: z.string().min(1),
  categoryId: z.string().nullable().optional(),
  // Advisory: rules and payee history win, unlike categoryId.
  categoryHintId: z.string().min(1).optional(),
  payeeName: nameField.nullable().optional(),
  amountCents: z.number().int(),
  date: transactionDateField,
  occurredAt: z.number().int().safe().nullable().optional(),
  notes: textField.nullable().optional(),
  // A person logging a row saw the money move, so omitted means cleared. Server-built legs set false themselves.
  cleared: z.boolean().default(true).describe("The bank's timing. Omitted means cleared. Send false for a row the bank has not posted yet."),
  origin: z.enum(TRANSACTION_ORIGINS).default("manual"),
  originRef: z.string().max(256).nullable().optional(),
  transferAccountId: z.string().nullable().optional(),
  transferGroupId: z.string().nullable().optional(),
  // Annotations, so a reconciled row accepts them. `rewardPointsUsed` is a count, not money: non-negative.
  bookingReference: z.string().max(128).nullable().optional(),
  documentReference: z.string().max(256).nullable().optional(),
  rewardPointsUsed: z.number().int().nonnegative().nullable().optional(),
  // Annotation: editable on a reconciled row, never added to a total; both fields or neither (validateProjectedState).
  originalAmountCents: originalAmountField.nullable().optional(),
  originalCurrency: originalCurrencyField.nullable().optional(),
});

// PATCH must not inherit POST defaults: an unrelated edit would rewrite cleared and origin.
const patchSchema = z.strictObject({
  accountId: z.string().min(1).optional(),
  categoryId: z.string().nullable().optional(),
  payeeName: nameField.nullable().optional(),
  amountCents: z.number().int().optional(),
  date: transactionDateField.optional(),
  occurredAt: z.number().int().safe().nullable().optional(),
  notes: textField.nullable().optional(),
  cleared: z.boolean().optional(),
  origin: z.enum(TRANSACTION_ORIGINS).optional(),
  originRef: z.string().max(256).nullable().optional(),
  transferAccountId: z.string().nullable().optional(),
  transferGroupId: z.string().nullable().optional(),
  // Annotations, so a reconciled row accepts them. `rewardPointsUsed` is a count, not money: non-negative.
  bookingReference: z.string().max(128).nullable().optional(),
  documentReference: z.string().max(256).nullable().optional(),
  rewardPointsUsed: z.number().int().nonnegative().nullable().optional(),
  // Annotation: editable on a reconciled row, never added to a total; both fields or neither (validateProjectedState).
  originalAmountCents: originalAmountField.nullable().optional(),
  originalCurrency: originalCurrencyField.nullable().optional(),
  // false sets a category on this row without teaching a payee rule. An agent
  // correcting one row a person dictated must not change future rows.
  learn: z.boolean().optional(),
  // true repoints this payee's LEARNED rule at the category this PATCH sets, in
  // the same command as the edit. A rule the person wrote is never touched.
  relearn: z.boolean().optional(),
});

const tagMembershipSchema = z.strictObject({
  tagIds: z.array(z.string().min(1)).max(100),
});

// The filters that choose which rows match. The CSV export takes exactly these, so a download is the register on screen.
// Raw query strings; searchTransactions validates them.
const searchFilterShape = {
  query: queryParam("Case-insensitive substring of payee, notes, booking or document reference. At most 512 characters.", { type: "string", maxLength: 512 }),
  startDate: queryParam("Inclusive first date, YYYY-MM-DD. Required with totals.", { type: "string", format: "date" }),
  endDate: queryParam("Inclusive last date, YYYY-MM-DD, on or after startDate. Required with totals.", { type: "string", format: "date" }),
  accountId: repeatedParam("Rows in ANY of these accounts."),
  categoryId: repeatedParam("Rows in ANY of these categories."),
  metric: queryParam("Activity lens: rows that contribute to this Overview figure.", { type: "string", enum: [...ACTIVITY_METRICS] }),
  tagId: repeatedParam("Rows carrying ANY of these tags."),
  filterPayee: repeatedParam("Register filter: rows whose payee name is ANY of these."),
  filterStatus: repeatedParam("Register filter: rows in ANY of these states.", ["cleared", "uncleared", "reconciled"]),
  filterType: repeatedParam("Register filter: rows of ANY of these kinds.", ["standard", "transfer", "reconciliation"]),
  filterFlow: queryParam("Register filter: in is positive amounts, out negative, spend the rows that count as spending.", { type: "string", enum: ["all", "in", "out", "spend"] }),
  filterGrouping: queryParam("How totals.groupNets buckets rows. Default date; none returns no buckets.", { type: "string", enum: ["date", "month", "year", "none"] }),
  excludeCategoryId: repeatedParam("Register filter: drop rows in ANY of these categories."),
  excludeUncategorised: booleanParam("Register filter: drop rows with no category."),
  minAmountCents: queryParam("Signed minor units; rows at or above this amount.", { type: "integer" }),
  maxAmountCents: queryParam("Signed minor units; rows at or below this amount, at or above minAmountCents.", { type: "integer" }),
  uncategorised: booleanParam("Only ordinary rows with no category."),
};
const searchQuerySchema = z.strictObject({
  ...searchFilterShape,
  totals: queryParam("Server-owned aggregates over every matching row, not the page. register: the Activity header figures. accounts: per-account activity. Both require startDate and endDate.", { type: "string", enum: ["register", "accounts"] }),
  cursor: queryParam("Opaque nextCursor from the previous page. Send the same filters with it; another user's edits can still move rows between pages."),
  limit: queryParam("Rows per page.", { type: "integer", minimum: 1, maximum: 200, default: 50 }),
});
// Not paged: the export walks every matching row itself.
const exportQuerySchema = z.strictObject(searchFilterShape);

function searchParamsFromUrl(url: string): TransactionSearchParams {
  const searchParams = new URL(url).searchParams;
  return {
    ...Object.fromEntries(searchParams),
    tagIds: searchParams.getAll("tagId"),
    accountIds: searchParams.getAll("accountId"),
    categoryIds: searchParams.getAll("categoryId"),
    filterPayeeNames: searchParams.getAll("filterPayee"),
    filterStatuses: searchParams.getAll("filterStatus"),
    filterTypes: searchParams.getAll("filterType"),
    excludeCategoryIds: searchParams.getAll("excludeCategoryId"),
  };
}
const suggestQuery = z.strictObject({ payeeName: z.string().optional(), notes: z.string().optional() });
// force is a command flag, the one key a write's query may carry; any other key fails by name.
// A create takes no query; a stale client's force or filter fails by name.
const createQuery = z.strictObject({});
const writeQuery = z.strictObject({ force: booleanParam("true overrides the reconcile lock. A person's decision: an agent never sends it.") });
const deleteQuery = z.strictObject({
  force: booleanParam("true overrides the reconcile lock on this row and its transfer sibling."),
});

export const transactionsRouter = new Hono<AppEnv>();

// Register before /:id so a literal path segment is never read as an id.
// The category a create for this payee would get; the web pre-fills it with this.
transactionsRouter.get("/suggest-category", (c) => {
  const query = suggestQuery.parse(c.req.query());
  const payeeName = query.payeeName ?? null;
  const notes = query.notes ?? null;
  const suggestion = suggestCategory(c.get("db"), { payeeName, notes });
  return c.json({ suggestion });
});

// Register before /:id so "search" can never be interpreted as an id.
transactionsRouter.get("/search", (c) => {
  searchQuerySchema.parse(c.req.query());
  const result = searchTransactions(c.get("db"), searchParamsFromUrl(c.req.url));
  return c.json({
    ...result,
    transactions: attachEditableFields(c.get("db"), attachTransactionTags(c.get("db"), result.transactions)),
  });
});

// A download of the register: same filters and order, transfers included.
transactionsRouter.get("/export.csv", (c) => {
  exportQuerySchema.parse(c.req.query());
  const params = searchParamsFromUrl(c.req.url);
  const csv = openTransactionCsv(c.get("db"), params);
  const filename = `worthnook-${params.startDate ?? "all"}-${params.endDate ?? "all"}.csv`;
  const headers = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
  };
  // Hono serves HEAD through this handler and drops the body without cancelling it, so a stream would hold the snapshot open.
  if (c.req.method === "HEAD") {
    csv.close();
    return c.body(null, 200, headers);
  }
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    // A throw here errors the stream, and the export has already closed itself.
    pull(controller) {
      const chunk = csv.nextChunk();
      if (chunk === null) controller.close();
      else controller.enqueue(encoder.encode(chunk));
    },
    cancel() {
      csv.close();
    },
  });
  return c.body(body, 200, headers);
});

/** The If-Match revision: covers the row and its attached tags, not a tag's own name or colour. */
function currentRevision(db: DbOrTx, row: Transaction): string {
  const tagIds = (attachTransactionTags(db, [row])[0]?.tags ?? []).map((tag) => tag.id);
  const keyed = { ...row, tagIds };
  return transactionRevision(keyed);
}

function ifMatchTags(c: Context<AppEnv>): Set<string> | undefined {
  const header = c.req.header("if-match");
  if (header === undefined) return undefined;
  return new Set(header.split(",").map((tag) => {
    const value = tag.trim();
    return value.startsWith("W/") ? value : value.replace(/^"(.*)"$/, "$1");
  }));
}

/** The optional If-Match precondition, checked in the same command as the write. A stale value is a 412 naming the current revision. */
function revisionRefusal(c: Context<AppEnv>, tx: DbOrTx, id: string, expected: Set<string>): Response | undefined {
  if (expected.has("*")) return undefined;
  const row = tx.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!row) return jsonError(c, 404, "not_found", "Not found");
  const revision = currentRevision(tx, row);
  if (expected.has(revision)) return undefined;
  return jsonError(c, 412, "revision_conflict", "The transaction changed. Read it again before editing.", { currentRevision: revision });
}

function withRevision(db: DbOrTx, transaction: Transaction) {
  return { transaction: attachEditableFields(db, attachTransactionTags(db, [transaction]))[0], revision: currentRevision(db, transaction) };
}

transactionsRouter.put("/:id/tags", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const parsed = tagMembershipSchema.parse(await readJson(c));
  const expected = ifMatchTags(c);
  const outcome = expected === undefined
    ? setTransactionTags(db, id, parsed.tagIds)
    : recordCommand(db, (tx) => revisionRefusal(c, tx, id, expected) ?? setTransactionTags(db, id, parsed.tagIds));
  if (outcome instanceof Response) return outcome;
  if (!outcome.ok) return outcomeError(c, outcome);
  return c.json(withRevision(db, outcome.transaction));
});

transactionsRouter.get("/:id", (c) => {
  const db = c.get("db");
  const result = db.transaction((tx) => {
    const row = tx.select().from(transactions)
      .where(eq(transactions.id, c.req.param("id"))).get();
    return row ? { ...withRevision(tx, row), cardPayment: cardPaymentHint(tx, row) } : null;
  });
  if (!result) return jsonError(c, 404, "not_found", "Not found");
  c.header("ETag", `"${result.revision}"`);
  return c.json(result);
});

const convertSchema = z.strictObject({
  counterpartAccountId: z.string().min(1),
  counterpartTransactionId: z.string().min(1).optional(),
});

// A person says the row is a card payment: link the one opposite leg, else synthesise the other leg uncleared.
transactionsRouter.post("/:id/convert-to-transfer", async (c) => {
  const db = c.get("db");
  const parsed = convertSchema.parse(await readJson(c));
  const result = convertToTransfer(db, c.req.param("id"), parsed.counterpartAccountId,
    { counterpartTransactionId: parsed.counterpartTransactionId });
  if (!result.ok) {
    return outcomeError(c, result, { ...(result.candidates === undefined ? {} : { candidates: result.candidates }) });
  }
  return c.json({ transaction: result.primary, mirror: result.mirror, linkedExisting: result.linkedExisting });
});

transactionsRouter.post("/", async (c) => {
  const db = c.get("db");
  // Create-only: a stored id fails the insert as a 409 transaction_exists, so no concurrent write slips in.
  createQuery.parse(c.req.query());
  const parsed = createSchema.parse(await readJson(c));
  const id = parsed.id ?? newId();
  const at = nowMs();
  const row = {
    id,
    accountId: parsed.accountId,
    categoryId: parsed.categoryId ?? null,
    payeeName: parsed.payeeName ?? null,
    amountCents: parsed.amountCents,
    date: parsed.date,
    occurredAt: parsed.occurredAt ?? null,
    notes: parsed.notes ?? null,
    cleared: parsed.cleared,
    origin: parsed.origin,
    originRef: parsed.originRef ?? null,
    transferAccountId: parsed.transferAccountId ?? null,
    transferGroupId: parsed.transferGroupId ?? null,
    bookingReference: parsed.bookingReference ?? null,
    documentReference: parsed.documentReference ?? null,
    rewardPointsUsed: parsed.rewardPointsUsed ?? null,
    originalAmountCents: parsed.originalAmountCents ?? null,
    originalCurrency: parsed.originalCurrency ?? null,
    createdAt: at,
    updatedAt: at,
  };

  if (row.transferAccountId) {
    if (row.transferAccountId === row.accountId) {
      return jsonError(c, 400, "invalid_transfer", "transferAccountId must differ from accountId");
    }
    const acctIds = [row.accountId, row.transferAccountId];
    const found = db
      .select({ id: accounts.id })
      .from(accounts)
      .where(inArray(accounts.id, acctIds))
      .all();
    const foundIds = new Set(found.map((a) => a.id));
    if (!foundIds.has(row.accountId) || !foundIds.has(row.transferAccountId)) {
      return jsonError(c, 400, "invalid_transfer", "accountId and transferAccountId must reference existing accounts");
    }
    const primary = recordCommand(db, (tx) => {
      const { id: primaryId } = createTransferPair(tx, row).primary;
      return tx.select().from(transactions).where(eq(transactions.id, primaryId)).get();
    });
    return createdJson(c, `/api/v1/transactions/${row.id}`, { transaction: primary });
  }

  // Rules normalize the row inside the atomic command; fields the payload names win over rule suggestions.
  const explicit = new Set<string>();
  for (const f of ["accountId", "categoryId", "payeeName", "notes"] as const) {
    if (Object.hasOwn(parsed, f)) explicit.add(f);
  }
  // The stored row, not the request: the rules engine and the card-payment
  // classifier may have filled fields the caller left out.
  const { id: createdId } = createTransaction(db, row, explicit, {
    categoryHintId: parsed.categoryHintId,
  });
  const created = db.select().from(transactions).where(eq(transactions.id, createdId)).get();
  return createdJson(c, `/api/v1/transactions/${createdId}`, { transaction: created });
});

transactionsRouter.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const raw = await readJson(c);
  // force is stripped before strict parsing so unknown fields return a named 400, not a seemingly saved edit.
  const forced = forceFlag(writeQuery.parse(c.req.query()).force, raw);
  const { learn, relearn, ...partial } = patchSchema.strict().parse(withoutForce(raw));
  if (relearn === true && (typeof partial.categoryId !== "string" || learn === false)) {
    return jsonError(c, 400, "invalid_relearn", "relearn needs the category this PATCH sets, and cannot be combined with learn: false.");
  }
  const expected = ifMatchTags(c);
  const outcome = expected === undefined
    ? patchTransaction(db, id, partial, { force: forced, learn, relearn })
    : recordCommand(db, (tx) => revisionRefusal(c, tx, id, expected) ?? patchTransaction(db, id, partial, { force: forced, learn, relearn }));
  if (outcome instanceof Response) return outcome;
  if (!outcome.ok) return outcomeError(c, outcome);
  return c.json(withRevision(db, outcome.transaction));
});

transactionsRouter.delete("/:id", (c) => {
  const db = c.get("db");
  const query = deleteQuery.parse(c.req.query());
  const id = c.req.param("id");
  const forced = forceFlag(query.force, undefined);
  const result: DeleteCoreResult = recordCommand(db, (tx) =>
    deleteTransactionCore(tx, id, { force: forced }),
  );
  if (result.status === "not_found") return jsonError(c, 404, "not_found", "Not found");
  if (result.status === "locked") return jsonError(c, 409, "conflict", result.error);
  return c.json({ deleted: true, id });
});

const revisionConflict = {
  description: "If-Match named a revision the row no longer has. Nothing was written; read the row again, then decide whether the edit still applies.",
  codes: ["revision_conflict"], fields: { currentRevision: z.string() },
};
const reconcileLock = "A reconciled row refuses a change to its financial fields with 409; annotations (notes, bookingReference, documentReference, rewardPointsUsed, originalAmountCents, originalCurrency) and tags stay editable. force=true, in the query or the body, overrides the lock and is a person's decision.";
const precondition = "Optional If-Match: the revision from GET /transactions/{id}, checked inside the write's own command, so a 412 revision_conflict means another writer changed the row or its tags since that read. Without the header the write is unconditional.";

registerContracts("/api/v1/transactions", {
  "GET /suggest-category": { summary: "Preview the category a create would get", query: suggestQuery,
    description: "The category the rules engine and payee history would give a new row with this payee and notes, so a form can pre-fill it. Nothing is written.",
    responses: { 200: z.object({
      suggestion: z.object({ categoryId: z.string(), source: z.enum(["rule", "dictionary", "history"]) }).nullable(),
    }) } },
  "GET /search": { summary: "Search the full ledger with keyset pagination", query: searchQuerySchema,
    description: "Every filter narrows the match; a repeated key (accountId, categoryId, tagId, filterPayee, filterStatus, filterType, excludeCategoryId) matches ANY of its values. Dates are inclusive. Rows come newest first by date, occurrence time, creation time and id. Follow nextCursor with the same filters; the cursor encodes the last row's position, so rows another user edits meanwhile can move between pages. Never add up pages: totals=register returns the figures over the whole match.",
    responses: { 200: searchResponse },
    errors: { 400: { description: "A filter is malformed or the combination is not allowed: totals without both dates, a malformed cursor, a reversed range.", codes: ["invalid_search", "validation_failed"] } } },
  "GET /export.csv": { summary: "Download the matching rows as CSV", query: exportQuerySchema,
    description: "The same filters as /transactions/search, every matching row in the same order, transfers included. Not paged.",
    responses: { 200: z.string() }, responseMediaType: "text/csv" },
  "GET /:id": { summary: "Get one transaction with its tags and revision",
    description: "The row, its attached tags and a revision that also travels as the ETag header. Send it back as If-Match on PATCH or PUT tags to refuse a write over a concurrent change. cardPayment is set when the row reads like a card payment still counted as spending or income.",
    responseHeaders: { 200: { ETag: { description: "The current row and tag-membership revision. Send this value as If-Match on a later write.", schema: z.string() } } },
    responses: { 200: revisedTransactionEnvelope.extend({ cardPayment: cardPaymentHintResponse }) } },
  "POST /": { summary: "Create a transaction", body: createSchema, query: createQuery,
    description: "Creates the row and returns the stored version, after rules filled what the body left out. With transferAccountId it creates both legs of a transfer in one command and returns the primary leg. Create-only: an id that is already stored is a 409 transaction_exists naming it, never an edit, so a caller-chosen id is a retry key and a retry reads that row back. Edits go through PATCH. A new row with an originRef already held on that account is a 409 source_identity_conflict naming the row that holds it: read that row rather than booking a second spend.",
    responses: { 201: transactionEnvelope },
    errors: { 409: { description: "The id is already stored, or the account already holds this originRef.", codes: ["transaction_exists", "source_identity_conflict"], fields: { transactionId: z.string(), accountId: z.string().optional(), originRef: z.string().optional() } } } },
  "PATCH /:id": { summary: "Edit fields of a transaction", body: patchSchema.extend({ force: z.boolean().optional() }), query: writeQuery,
    requestHeaders: { "If-Match": { description: "Optional revision from GET /transactions/{id}. A stale value returns 412 without writing.", schema: z.string() } },
    description: `Changes only the fields sent; nothing is defaulted. An edit on one transfer leg mirrors amount, date and notes onto the other and keeps both uncategorised. Setting categoryId teaches a payee rule from recent history unless learn is false; relearn: true instead repoints the payee's learned rule at this category in the same command, so a failed relearn leaves the row unchanged, and a rule the person wrote is never touched. ${reconcileLock} ${precondition}`,
    responses: { 200: revisedTransactionEnvelope },
    errors: { 400: { description: "A field is malformed, or relearn came without the category this PATCH sets or with learn: false.", codes: ["invalid_relearn", "bad_request", "validation_failed", "invalid_json"] }, 409: { description: "The reconcile lock refused a financial change, or the destination account already holds this source identity.", codes: ["conflict", "source_identity_conflict"], fields: { transactionId: z.string().optional(), accountId: z.string().optional(), originRef: z.string().optional() } }, 412: revisionConflict } },
  "DELETE /:id": { summary: "Delete a transaction", query: deleteQuery,
    description: "Deleting either leg of a transfer deletes both. A bank message booked as this row keeps its capture, so the same message does not book again. A reconciled row, or a transfer with a reconciled leg, refuses with 409 unless force=true.",
    responses: { 200: deletedResponse },
    errors: { 409: { description: "The reconcile lock refused the delete.", codes: ["conflict"] } } },
  "PUT /:id/tags": { summary: "Replace a transaction's tags", body: tagMembershipSchema,
    requestHeaders: { "If-Match": { description: "Optional revision from GET /transactions/{id}. A stale value returns 412 without writing.", schema: z.string() } },
    description: `Sets the complete tag membership in one command: tags not in the list are removed, an empty list removes all. An archived tag stays attached and removable but cannot be added. Tags are annotations, so a reconciled row accepts this without force. ${precondition}`,
    responses: { 200: revisedTransactionEnvelope },
    errors: { 412: revisionConflict } },
  "POST /:id/convert-to-transfer": { summary: "Turn a row into one leg of a card payment transfer", body: convertSchema,
    description: "Links the one unlinked opposite row on counterpartAccountId within three days, or synthesises that leg uncleared. When several rows could be the other leg the answer is a 409 naming them in candidates; send one as counterpartTransactionId.",
    responses: { 200: z.object({ transaction: transactionResponse, mirror: transactionResponse, linkedExisting: z.boolean() }) },
    errors: { 409: { description: "A reconciled row refuses the conversion, or several rows could be the other leg.", codes: ["conflict"], fields: { candidates: z.array(z.string()).optional().describe("Present only when several rows could be the other leg.") } } } },
});
