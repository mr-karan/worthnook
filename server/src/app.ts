import type { LanguageModel } from "ai";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { requestId } from "hono/request-id";
import { ZodError } from "zod";

import { ownerConfig } from "./server_settings.ts";
import { IMPORT_PREVIEWS, IMPORTS } from "./imports/kinds.ts";
import { currentAlerts } from "./alerts/alerts.ts";
import { upcomingReminders } from "./alerts/reminders.ts";
import type { App } from "./auth/apps.ts";
import type { ExpenseToken } from "./auth/expense_tokens.ts";
import { sessionAuth, type LiveSession } from "./auth/sessions.ts";
import type { BackupStatus } from "./backup/scheduler.ts";
import type { AppConfig } from "./config.ts";
import type { Db } from "./db/index.ts";
import { DomainError, jsonError, normalizeErrorBody } from "./errors.ts";
import { LlmHttpError } from "./llm/client.ts";
import { mountMcp } from "./mcp.ts";
import { openApi } from "./openapi.ts";
import { matchedOperations, operation, operations } from "./routes/operation.ts";
import { log } from "./log.ts";
import { ledgerEtag } from "./middleware/ledger_etag.ts";
import { rateLimit } from "./middleware/rate_limit.ts";
import { requestLog } from "./middleware/request_log.ts";
import { securityHeaders } from "./middleware/security_headers.ts";
import { accountsRouter } from "./routes/accounts.ts";
import { aiRouter } from "./routes/ai.ts";
import { receiptsRouter } from "./routes/receipts.ts";
import { authRouter } from "./routes/auth.ts";
import { budgetRouter } from "./routes/budget.ts";
import { cashFlowRouter } from "./routes/cash_flow.ts";
import { categoriesRouter } from "./routes/categories.ts";
import { mountChanges } from "./routes/changes.ts";
import { mountEvents } from "./routes/events.ts";
import { expensesRouter } from "./routes/expenses.ts";
import { appsRouter, ownAppRouter } from "./routes/apps.ts";
import { expenseTokensRouter } from "./routes/expense_tokens.ts";
import { importRouter } from "./routes/import.ts";
import { healthRouter } from "./routes/health.ts";
import { monthRouter } from "./routes/month.ts";
import { overviewRouter } from "./routes/overview.ts";
import { payeesRouter } from "./routes/payees.ts";
import { billsRouter } from "./routes/bills.ts";
import { bootstrapRouter } from "./routes/bootstrap.ts";
import { reportsRouter } from "./routes/reports.ts";
import { savedReportsRouter } from "./routes/saved_reports.ts";
import { settingsRouter } from "./routes/settings.ts";
import { tagsRouter } from "./routes/tags.ts";
import { tokensRouter } from "./routes/tokens.ts";
import { transactionsRouter } from "./routes/transactions.ts";
import { webRouter } from "./routes/web.ts";
import { plainIssueText } from "./validation_text.ts";

export type AppEnv = {
  Bindings: { server?: Bun.Server<unknown> };
  Variables: {
    db: Db;
    config: AppConfig;
    /** The request's live session, or null for none (an open server or a public path). */
    sessionId: string | null;
    session: LiveSession | null;
    /** Set when the request carries a token that can only add expenses. */
    expenseToken: ExpenseToken | null;
    /** Set when the request carries an app's token. */
    app: App | null;
    /** Set only by tests; Ask otherwise builds its model from config. */
    askModel: LanguageModel | undefined;
    onBackupsChanged: () => void;
    backupStatus: BackupStatus;
  };
};

export interface AppContext {
  db: Db;
  config: AppConfig;
  /** Replaces the configured Ask model, so tests stream without a network. */
  askModel?: LanguageModel;
  /** Puts a newly saved backup schedule to work. */
  onBackupsChanged?: () => void;
  /** Kept up to date by the backup schedule. */
  backupStatus?: BackupStatus;
}

export function createApp(ctx: AppContext) {
  const app = new Hono<AppEnv>();
  const { config } = ctx;

  app.use("*", requestId());
  app.use("*", requestLog());
  app.use("*", securityHeaders());
  app.use("*", compress());
  app.use("/api/*", cors());

  // Every JSON error leaves with the same {error, code} shape, whichever layer wrote it.
  app.use("*", async (c, next) => {
    await next();
    const res = c.res;
    if (res.status < 400 || !res.headers.get("content-type")?.includes("application/json")) return;
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // A non-JSON body labelled JSON: the fallback message stands in.
    }
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    c.res = new Response(JSON.stringify(normalizeErrorBody(res.status, body)), { status: res.status, headers });
  });

  const usual = bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => jsonError(c, 413, "payload_too_large", "Payload too large"),
  });
  // Imports check the owner before applying their own limit.
  app.use("*", (c, next) => c.req.method === "POST" && matchedOperations(c).some(name => IMPORTS.includes(name) || IMPORT_PREVIEWS.includes(name))
    ? next() : usual(c, next));

  app.use("*", async (c, next) => {
    c.set("db", ctx.db);
    c.set("config", config);
    c.set("sessionId", null);
    c.set("session", null);
    c.set("expenseToken", null);
    c.set("app", null);
    c.set("askModel", ctx.askModel);
    c.set("onBackupsChanged", ctx.onBackupsChanged ?? (() => {}));
    c.set("backupStatus", ctx.backupStatus ?? { failure: null });
    await next();
  });

  app.use("*", sessionAuth(config.requireAuth, matchedOperations));

  const trustProxy = config.trustProxy;
  app.use("/api/v1/auth/setup", rateLimit({ max: 10, windowMs: 60_000, bucket: "setup", trustProxy }));
  app.use("/api/v1/auth/login", rateLimit({ max: 10, windowMs: 60_000, bucket: "login", trustProxy }));
  app.use("/api/v1/auth/password", rateLimit({ max: 10, windowMs: 60_000, bucket: "password", trustProxy }));
  app.use("/api/v1/auth/password-reset/*", rateLimit({ max: 10, windowMs: 60_000, bucket: "password-reset", trustProxy }));
  for (const path of ["passkeys/login/*", "passkeys/register/*", "recovery/*", "invites/*", "server/assistant/test", "server/alerts/test", "push/test"]) {
    app.use("/api/v1/auth/" + path, rateLimit({ max: 20, windowMs: 60_000, bucket: path, trustProxy }));
  }
  // Mounted after the session gate so an unauthenticated caller cannot spend the owner's model budget.
  const modelLimit = rateLimit({
    max: () => ownerConfig(ctx.db, config).rateLimit.aiPerMinute,
    windowMs: 60_000,
    bucket: "ai",
    trustProxy,
    maxConcurrent: () => ownerConfig(ctx.db, config).rateLimit.aiConcurrent,
  });
  for (const path of ["ai", "receipts"]) app.use(`/api/v1/${path}/*`, modelLimit);
  app.use("/api/v1/ai/*", async (c, next) => {
    if (!ownerConfig(ctx.db, config).ai.enabled) return jsonError(c, 503, "unavailable", "AI is not configured on this server");
    return next();
  });

  // Sign-in, tokens, health and live events depend on more than the ledger, so they stay out.
  const unchanged = ledgerEtag();
  for (const path of ["accounts", "alerts", "bills", "bootstrap", "budget", "cash-flow", "categories", "category-groups", "changes",
    "month", "overview", "payees", "reminders", "reports", "settings", "tags", "transactions"]) app.use(`/api/v1/${path}/*`, unchanged);

  app.route("/api/v1/health", healthRouter);
  app.route("/api/v1/auth", authRouter);
  app.route("/api/v1/auth/import", importRouter);
  app.route("/api/v1/tokens/expenses", expenseTokensRouter);
  app.route("/api/v1/tokens/apps", appsRouter);
  app.route("/api/v1/app", ownAppRouter);
  app.route("/api/v1/tokens", tokensRouter);
  app.route("/api/v1/expenses", expensesRouter);
  app.route("/api/v1/settings", settingsRouter);
  app.route("/api/v1/accounts", accountsRouter);
  app.route("/api/v1", cashFlowRouter);
  app.route("/api/v1/category-groups", categoriesRouter.groups);
  app.route("/api/v1/categories", categoriesRouter.categories);
  app.route("/api/v1/payees", payeesRouter);
  app.route("/api/v1/transactions", transactionsRouter);
  app.route("/api/v1/tags", tagsRouter);
  app.route("/api/v1/budget", budgetRouter);
  app.route("/api/v1/bills", billsRouter);
  app.route("/api/v1/bootstrap", bootstrapRouter);
  app.route("/api/v1/reports", reportsRouter);
  app.route("/api/v1/reports/saved", savedReportsRouter);
  app.route("/api/v1/overview", overviewRouter);
  app.route("/api/v1/month", monthRouter);
  app.route("/api/v1/ai", aiRouter);
  app.route("/api/v1/receipts", receiptsRouter);
  mountChanges(app);
  operation(app, "GET", "/api/v1/alerts", "list_alerts",
    "List what needs attention now: bills due, short accounts and overspent categories.", null, c => c.json({ alerts: currentAlerts(c.get("db")) }));
  operation(app, "GET", "/api/v1/reminders", "list_reminders",
    "List what to remind the household of in the next 30 days, and when: bills, card payments, accounts that will run short, the week's loose ends and a new month.", null, c => c.json({ reminders: upcomingReminders(c.get("db")) }));
  mountEvents(app);
  const api = operations(app);
  let spec: ReturnType<typeof openApi> | undefined;
  app.get("/api/v1/openapi.json", c => c.json(spec ??= openApi(api, config.version)));
  mountMcp(app, api, config.version, () => ownerConfig(ctx.db, config).ai.enabled);
  // Mounted last so it never shadows /api/v1/*.
  app.route("/", webRouter);

  app.onError((error, c) => {
    if (error instanceof ZodError) {
      const issues = error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      const fields = error.issues
        .slice(0, 5)
        .map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${plainIssueText(i)}` : plainIssueText(i)))
        .join("; ");
      return jsonError(c, 400, "validation_failed", `Invalid request: ${fields}${issues.length > 5 ? "; …" : ""}`, { issues });
    }
    const requestId = c.get("requestId");
    if (error instanceof DomainError) {
      // A refusal is the server working. Only its own faults are errors.
      log[error.status < 500 ? "warn" : "error"]("request_error", { requestId, status: error.status, code: error.code });
      return jsonError(c, error.status, error.code, error.message, { ...error.details });
    }
    // Provider refusal (402, 429, 5xx): pass its words through, since the operator needs them.
    if (error instanceof LlmHttpError) {
      log.error("request_error", { requestId, status: 502, code: "model_provider_error", providerStatus: error.status });
      return jsonError(c, 502, "model_provider_error", `The AI model provider rejected the request: ${error.message}`, { providerStatus: error.status });
    }
    log.error("request_error", { requestId, status: 500, code: "internal_error", stack: error.stack });
    return jsonError(c, 500, "internal_error", "Internal server error.");
  });

  app.notFound((c) => jsonError(c, 404, "not_found", `No route for ${c.req.method} ${c.req.path}.`));

  return app;
}
