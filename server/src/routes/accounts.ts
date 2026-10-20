import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { isUser } from "../auth/users.ts";
import type { Db } from "../db/index.ts";
import { accounts, recurrences, transactions } from "../db/schema.ts";
import { DomainError, jsonError } from "../errors.ts";
import { newId, recordCommand, type DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { deleteTransactionCore } from "../transactions/mutations.ts";
import { reconcileAccount } from "../transactions/reconcile.ts";
import { withBalances } from "../accounts/balances.ts";
import { accountKindSchema, isTrackingKind } from "../accounts/kinds.ts";
import { updateTrackingBalance } from "../accounts/tracking.ts";
import { todayInTimezone } from "../time.ts";
import { nameField, transactionDateField, createdJson } from "./_fields.ts";
import { readJson, registerContracts } from "./_fields.ts";
import { accountResponse, deletedResponse } from "./_responses.ts";

const ownerUserIdField = z.string().min(1).nullable();
// 31 means the last day of a shorter month.
const billingDayField = z.number().int().min(1).max(31).nullable();

const createSchema = z.strictObject({
  id: z.string().min(1).optional(),
  name: nameField,
  kind: accountKindSchema.default("checking"),
  openingBalanceCents: z.number().int().default(0),
  reconciledBalanceCents: z.number().int().nullable().optional(),
  reconciledAt: z.number().int().nullable().optional(),
  // Defaults to on-budget, except a tracking kind, which is always off-budget.
  onBudget: z.boolean().optional(),
  archived: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  ownerUserId: ownerUserIdField.optional(),
  statementDay: billingDayField.optional(),
  paymentDueDay: billingDayField.optional(),
});

// Not `createSchema.partial()`: Zod keeps create defaults through partial(), so a sparse PATCH would reset omitted fields.
const patchSchema = z.strictObject({
  name: nameField.optional(),
  kind: accountKindSchema.optional(),
  openingBalanceCents: z.number().int().optional(),
  reconciledBalanceCents: z.number().int().nullable().optional(),
  reconciledAt: z.number().int().nullable().optional(),
  onBudget: z.boolean().optional(),
  archived: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  ownerUserId: ownerUserIdField.optional(),
  statementDay: billingDayField.optional(),
  paymentDueDay: billingDayField.optional(),
  frozenSince: transactionDateField.nullable().optional(),
});

const balanceSchema = z.strictObject({
  balanceCents: z.number().int(),
  asOf: transactionDateField.optional(),
});

const reconcileSchema = z.strictObject({
  targetBalanceCents: z.number().int(),
  createAdjustment: z.boolean().optional(),
  asOf: transactionDateField.optional(),
});

function unknownOwner(db: Db, ownerUserId: string | null | undefined): boolean {
  if (ownerUserId === undefined || ownerUserId === null) return false;
  return !isUser(db, ownerUserId);
}

const UNKNOWN_OWNER_ERROR = "ownerUserId must be the id of a user, or null";

/** `currencyCode` is always resolved, never NULL (NULL in storage means the locked plan currency). */
function accountView<T extends { currencyCode: string | null }>(row: T, planCurrency: string): T & { currencyCode: string } {
  return { ...row, currencyCode: row.currencyCode ?? planCurrency };
}

/** A stored account without its generated column, which SQLite refuses to write. */
function writableAccount<T extends { openingBalancePlanCents?: number | null }>(row: T): Omit<T, "openingBalancePlanCents"> {
  const { openingBalancePlanCents: _generated, ...writable } = row;
  return writable;
}

/** Create-only: the failed insert is the existence check, so a concurrent create cannot slip in. */
function insertAccountRow(tx: DbOrTx, row: typeof accounts.$inferInsert): void {
  try {
    tx.insert(accounts).values(row).run();
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "SQLITE_CONSTRAINT_PRIMARYKEY") throw error;
    throw new DomainError(`Account ${row.id} already exists.`, 409, "account_exists", { accountId: row.id });
  }
}

function readAccount(db: Db, id: string) {
  const row = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!row) throw new Error(`account ${id} vanished inside its own command`);
  return row;
}

export const accountsRouter = new Hono<AppEnv>();

accountsRouter.get("/", (c) => {
  const db = c.get("db");
  const rows = db.select().from(accounts).all();
  const plan = c.get("config").defaultCurrency;
  return c.json({ accounts: withBalances(db, rows).map((row) => accountView(row, plan)) });
});

accountsRouter.post("/", async (c) => {
  const db = c.get("db");
  const parsed = createSchema.parse(await readJson(c));
  if (unknownOwner(c.get("db"), parsed.ownerUserId)) {
    return jsonError(c, 400, "unknown_owner", UNKNOWN_OWNER_ERROR);
  }
  const id = parsed.id ?? newId();
  const at = nowMs();
  const row = {
    id,
    name: parsed.name,
    kind: parsed.kind,
    openingBalanceCents: parsed.openingBalanceCents,
    reconciledBalanceCents: parsed.reconciledBalanceCents ?? null,
    reconciledAt: parsed.reconciledAt ?? null,
    onBudget: parsed.onBudget ?? !isTrackingKind(parsed.kind),
    archived: parsed.archived,
    sortOrder: parsed.sortOrder,
    ownerUserId: parsed.ownerUserId ?? null,
    statementDay: parsed.statementDay ?? null,
    paymentDueDay: parsed.paymentDueDay ?? null,
    createdAt: at,
    updatedAt: at,
  };
  recordCommand(db, (tx) => { insertAccountRow(tx, row); });
  return createdJson(c, `/api/v1/accounts/${id}`, { account: accountView(readAccount(db, id), c.get("config").defaultCurrency) });
});

accountsRouter.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const partial = patchSchema.parse(await readJson(c));
  if (unknownOwner(c.get("db"), partial.ownerUserId)) {
    return jsonError(c, 400, "unknown_owner", UNKNOWN_OWNER_ERROR);
  }
  const existing = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");
  // A tracking kind goes off-budget unless the caller says otherwise, which integrity then refuses.
  const offBudget = partial.kind !== undefined && isTrackingKind(partial.kind) && partial.onBudget === undefined
    ? { onBudget: false } : {};
  const next = { ...existing, ...partial, ...offBudget, updatedAt: nowMs() };
  if (next.frozenSince !== null && next.kind !== "credit_card") {
    return jsonError(c, 400, "frozen_not_card", "Only a credit card can be frozen");
  }
  recordCommand(db, (tx) => {
    tx.update(accounts).set(writableAccount(next)).where(eq(accounts.id, id)).run();
  });
  return c.json({ account: accountView(readAccount(db, id), c.get("config").defaultCurrency) });
});

accountsRouter.post("/:id/reconcile", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");
  const parsed = reconcileSchema.parse(await readJson(c));
  const result = reconcileAccount(db, id, parsed.targetBalanceCents, {
    createAdjustment: parsed.createAdjustment,
    asOf: parsed.asOf ?? todayInTimezone(c.get("config").timezone),
  });
  return c.json(result);
});

// The difference is a reconciliation adjustment: it moves net position, never cash flow.
accountsRouter.post("/:id/balance", async (c) => {
  const parsed = balanceSchema.parse(await readJson(c));
  const asOf = parsed.asOf ?? todayInTimezone(c.get("config").timezone);
  return c.json(updateTrackingBalance(c.get("db"), c.req.param("id"), parsed.balanceCents, asOf));
});

accountsRouter.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");

  // The account's rows and the other leg of each of its transfers.
  const cascade = or(
    eq(transactions.accountId, id),
    inArray(
      transactions.transferGroupId,
      db
        .select({ transferGroupId: transactions.transferGroupId })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, id),
            isNotNull(transactions.transferGroupId),
          ),
        ),
    ),
  );
  const removing = new Set(
    db
      .select({ id: transactions.id })
      .from(transactions)
      .where(cascade)
      .all()
      .map((row) => row.id),
  );
  recordCommand(db, (tx) => {
    for (const txnId of removing) {
      // force: an account delete supersedes reconcile locks. Rows an earlier cascade removed return not_found and no-op.
      const result = deleteTransactionCore(tx, txnId, { force: true });
      // Unreachable with force; throwing rolls the whole command back.
      if (result.status === "locked") throw new Error(result.error);
    }
    const recurrenceRows = tx
      .select({ id: recurrences.id })
      .from(recurrences)
      .where(eq(recurrences.accountId, id))
      .all();
    if (recurrenceRows.length > 0) {
      tx.delete(recurrences).where(eq(recurrences.accountId, id)).run();
    }
    tx.delete(accounts).where(eq(accounts.id, id)).run();
  });
  return c.json({ deleted: true, id });
});

registerContracts("/api/v1/accounts", {
  "GET /": { responses: { 200: z.object({ accounts: z.array(accountResponse.extend({ balanceCents: z.number().int().describe("In the account currency."), balancePlanCents: z.number().int().describe("In the plan currency; the only balance that may be added across accounts.") })) }) } },
  "POST /": { summary: "Create an account", body: createSchema,
    description: "Create-only: an id that is already stored is a 409 account_exists naming it, never an edit. Edits go through PATCH.",
    responses: { 201: z.object({ account: accountResponse }) },
    errors: { 409: { description: "The id is already stored.", codes: ["account_exists"], fields: { accountId: z.string() } } } },
  "PATCH /:id": { body: patchSchema, responses: { 200: z.object({ account: accountResponse }) },
    errors: { 400: { description: "frozenSince is set on an account that is not a credit card.", codes: ["frozen_not_card", "validation_failed", "unknown_owner"] } } },
  "POST /:id/reconcile": { summary: "Reconcile an account balance", body: reconcileSchema,
    description: "Compares the stated bank balance with the account's cleared balance through asOf. A zero difference locks cleared rows. A nonzero difference locks nothing unless createAdjustment is true; adjustments are annotations to the balance, not ordinary cash flow.",
    responses: { 200: z.object({
    clearedCents: z.number().int(), diffCents: z.number().int(), locked: z.boolean(),
    adjustmentId: z.string().nullable(), reconciledCount: z.number().int(),
  }) } },
  "POST /:id/balance": { summary: "Update a tracking account balance", body: balanceSchema,
    description: "Sets an asset or liability account's balance through asOf (default today). The difference becomes one reconciliation adjustment, which moves the position and never counts as cash flow. A liability's balance is negative while owed.",
    responses: { 200: z.object({
      previousCents: z.number().int(), diffCents: z.number().int(), adjustmentId: z.string().nullable(),
    }) },
    errors: { 409: { description: "The account is not an asset or liability account, or it has a balance update dated after asOf.", codes: ["not_tracking_account", "later_balance_update"] } } },
  "DELETE /:id": { responses: { 200: deletedResponse } },
});
