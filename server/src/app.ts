import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { requestId } from "hono/request-id";
import { ZodError } from "zod";

import type { AppBindings } from "./request_env.ts";
import { mcpRouter } from "./mcp/http.ts";

import { apiAuth, requireTrustedOrigin } from "./auth/middleware.ts";
import type { Scope } from "./auth/scopes.ts";
import type { WebAuth } from "./auth/sessions.ts";
import type { AppConfig } from "./config.ts";
import type { Db } from "./db/index.ts";
import { DomainError, normalizeErrorBody, jsonError } from "./errors.ts";
import { log } from "./log.ts";
import { LlmHttpError } from "./llm/client.ts";
import { accountsRouter } from "./routes/accounts.ts";
import { adminUsersRouter } from "./routes/admin_users.ts";
import { authRouter, ownPasswordRouter } from "./routes/auth.ts";
import { aiRouter } from "./routes/ai.ts";
import { assistantRouter } from "./routes/assistant.ts";
import { budgetRouter } from "./routes/budget.ts";
import { budgetGoalsRouter } from "./routes/budget_goals.ts";
import { monthAheadRouter } from "./routes/month_ahead.ts";
import { capturesRouter } from "./routes/captures.ts";
import { categoriesRouter } from "./routes/categories.ts";
import { categorySuggestionsRouter } from "./routes/category_suggestions.ts";
import { healthRouter } from "./routes/health.ts";
import { importReconciliationRouter } from "./routes/import_reconciliation.ts";
import { importStatementsRouter } from "./routes/import_statements.ts";
import { createOpenApiRouter } from "./routes/openapi.ts";
import { currenciesRouter } from "./routes/currencies.ts";
import { usersRouter } from "./routes/users.ts";
import { bankSmsFilter } from "./middleware/bank_sms_filter.ts";
import { rateLimit } from "./middleware/rate_limit.ts";
import { requestLog } from "./middleware/request_log.ts";
import { payeesRouter } from "./routes/payees.ts";
import { recurrencesRouter } from "./routes/recurrences.ts";
import { reportsRouter } from "./routes/reports.ts";
import { reportsInsightsRouter } from "./routes/reports_insights.ts";
import { netPositionRouter } from "./routes/net_position.ts";
import { reportsMerchantsRouter } from "./routes/reports_merchants.ts";
import { reportsRecurringRouter } from "./routes/reports_recurring.ts";
import { reportsPaceRouter } from "./routes/reports_pace.ts";
import { reportsCardCyclesRouter } from "./routes/reports_card_cycles.ts";
import { reportsCardCostsRouter } from "./routes/reports_card_costs.ts";
import { rulesRouter } from "./routes/rules.ts";
import { settingsRouter } from "./routes/settings.ts";
import { smsRouter } from "./routes/sms.ts";
import { overviewRouter } from "./routes/overview.ts";
import { standingRouter } from "./routes/standing.ts";
import { monthRouter } from "./routes/month.ts";
import { transactionsRouter } from "./routes/transactions.ts";
import { tagsRouter } from "./routes/tags.ts";
import { keysRouter } from "./routes/keys.ts";
import { isOAuthProtocolPath, oauthProtocolRouter, oauthSessionRouter } from "./routes/oauth.ts";
import { webRouter } from "./routes/web.ts";
import { plainIssueText } from "./validation_text.ts";

export type AppEnv = {
  Bindings: AppBindings;
  Variables: {
    db: Db;
    config: AppConfig;
    web: WebAuth | undefined;
    /** The session's user or the API key's owner; null for a keyless request to an open server. */
    userId: string | null;
    credentialScopes: ReadonlySet<Scope> | "all";
  };
};

export interface AppContext {
  db: Db;
  config: AppConfig;
  /** Tests needing neither leave it out: cookies are ignored, keys get 401, login routes 503. */
  web?: WebAuth;
}

export function createApp(ctx: AppContext) {
  const app = new Hono<AppEnv>();

  app.use("*", requestId());
  app.use("*", requestLog());
  // Register pages are large JSON on a phone link; compress() leaves event streams alone.
  app.use("*", compress());
  const restCors = cors();
  app.use("*", (c, next) => c.req.path === "/mcp" ? next() : restCors(c, next));

  app.use("*", async (c, next) => {
    await next();
    if (c.req.path === "/mcp" || isOAuthProtocolPath(c.req.path)) return;
    const res = c.res;
    if (res.status < 400) return;
    if (!res.headers.get("content-type")?.includes("application/json")) return;
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // A non-JSON body labelled JSON: the fallback message stands in.
    }
    // Keep the other headers: a refused login still expires its cookie, a rate limit still says when to retry.
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    c.res = new Response(JSON.stringify(normalizeErrorBody(res.status, body)), {
      status: res.status,
      headers,
    });
  });

  // An oversized base64 receipt image must not exhaust memory.
  const restBodyLimit = bodyLimit({
    maxSize: 15 * 1024 * 1024,
    onError: (c) => jsonError(c, 413, "payload_too_large", "Payload too large"),
  });
  app.use("*", (c, next) => c.req.path === "/mcp" ? next() : restBodyLimit(c, next));

  app.use("*", async (c, next) => {
    c.set("db", ctx.db);
    c.set("config", ctx.config);
    c.set("web", ctx.web);
    c.set("userId", null);
    c.set("credentialScopes", "all");
    await next();
  });

  app.route("/mcp", mcpRouter((request, bindings) => app.fetch(request, bindings)));

  app.use("*", apiAuth({ enforce: ctx.config.requireAuth, web: ctx.web }));

  app.use("/api/v1/auth/setup", requireTrustedOrigin);
  app.use("/api/v1/auth/setup", rateLimit({ max: 10, windowMs: 60_000, bucket: "setup", trustProxy: ctx.config.trustProxy }));
  app.use("/api/v1/auth/setup", bodyLimit({
    maxSize: 4096,
    onError: (c) => jsonError(c, 413, "payload_too_large", "Payload too large"),
  }));
  app.use("/api/v1/admin/*", requireTrustedOrigin);

  // Mounted after the key gate so unauthenticated callers cannot spend a real caller's budget; separate buckets keep phone and webapp AI apart.
  const trustProxy = ctx.config.trustProxy;
  const modelCostGuard = (bucket: string) =>
    rateLimit({
      max: ctx.config.rateLimit.aiPerMinute,
      windowMs: 60_000,
      bucket,
      trustProxy,
      maxConcurrent: ctx.config.rateLimit.aiConcurrent,
    });
  const smsGuard = modelCostGuard("sms");
  app.use("/api/v1/ai/*", modelCostGuard("ai"));
  app.use("/api/v1/sms/*", smsGuard);
  app.use("/api/v1/assistant/*", modelCostGuard("assistant"));
  app.use("/api/v1/captures/:id/reparse", smsGuard);
  app.use("/api/v1/import/statements", modelCostGuard("import"));

  // Spend nothing on text that is obviously not a bank message.
  app.use("/api/v1/sms/*", bankSmsFilter());

  // Refuse /api/v1/ai/* cleanly without a real model key instead of failing opaquely at the provider.
  app.use("/api/v1/ai/*", async (c, next) => {
    if (!ctx.config.ai.enabled) {
      return jsonError(c, 503, "unavailable", "AI is not configured on this server");
    }
    return next();
  });

  app.route("/api/v1/health", healthRouter);
  app.route("/api/v1/accounts", accountsRouter);
  app.route("/api/v1/category-groups", categoriesRouter.groups);
  app.route("/api/v1/categories", categoriesRouter.categories);
  app.route("/api/v1/payees", payeesRouter);
  app.route("/api/v1/transactions", transactionsRouter);
  app.route("/api/v1/tags", tagsRouter);
  // Envelope plan (assigned, activity, available, Ready to Assign), distinct from the raw /budgets CRUD.
  app.route("/api/v1/budget/month-ahead", monthAheadRouter);
  app.route("/api/v1/budget", budgetRouter);
  app.route("/api/v1/budget", budgetGoalsRouter);
  app.route("/api/v1/recurrences", recurrencesRouter);
  app.route("/api/v1/reports", reportsRouter);
  app.route("/api/v1/reports", reportsInsightsRouter);
  app.route("/api/v1/net-position", netPositionRouter);
  app.route("/api/v1/reports/recurring", reportsRecurringRouter);
  app.route("/api/v1/reports/merchants", reportsMerchantsRouter);
  app.route("/api/v1/reports/pace", reportsPaceRouter);
  app.route("/api/v1/reports/card-cycles", reportsCardCyclesRouter);
  app.route("/api/v1/reports/card-costs", reportsCardCostsRouter);
  app.route("/api/v1/overview", overviewRouter);
  app.route("/api/v1/standing", standingRouter);
  app.route("/api/v1/month", monthRouter);
  app.route("/api/v1/rules", rulesRouter);
  app.route("/api/v1/ai", aiRouter);
  app.route("/api/v1/ai", categorySuggestionsRouter);
  app.route("/api/v1/assistant", assistantRouter((request, bindings) => app.fetch(request, bindings)));
  app.route("/api/v1/sms", smsRouter);
  app.route("/api/v1/captures", capturesRouter);
  // Statement reconciliation: rows from an agent or the upload (which keeps nothing). Read-only classification plus bounded confirmation.
  app.route("/api/v1/import", importReconciliationRouter);
  app.route("/api/v1/import", importStatementsRouter);
  app.route("/api/v1/users", usersRouter);
  app.route("/api/v1/users", ownPasswordRouter);
  app.route("/api/v1/currencies", currenciesRouter);
  app.route("/api/v1/settings", settingsRouter);
  app.route("/api/v1/keys", keysRouter);
  app.route("/api/v1/auth", authRouter);
  app.route("/api/v1/admin/users", adminUsersRouter);
  app.route("/api/v1/oauth", oauthSessionRouter);

  // OpenAPI paths come from Hono's registered routes so new endpoints cannot silently drop out.
  app.route(
    "/api/v1",
    createOpenApiRouter(() => app.routes, ctx.config.version),
  );

  app.route("/", oauthProtocolRouter);

  // Mounted last so it never shadows /api/v1/*.
  app.route("/", webRouter);

  app.onError((error, c) => {
    if (error instanceof ZodError) {
      const issues = error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      }));
      // `issues` keeps the validator's words for clients that map fields; the message is for people.
      const fields = error.issues
        .slice(0, 5)
        .map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${plainIssueText(i)}` : plainIssueText(i)))
        .join("; ");
      return jsonError(c, 400, "validation_failed", `Invalid request: ${fields}${issues.length > 5 ? "; …" : ""}`, { issues });
    }
    const requestId = c.get("requestId");
    if (error instanceof DomainError) {
      log.error("request_error", {
        requestId,
        status: error.status,
        code: error.code,
        stack: error.status >= 500 ? error.stack : undefined,
      });
      return jsonError(c, error.status, error.code, error.message, { ...error.details });
    }
    // Provider refusal (402, 429, 5xx): pass its words through, since the operator needs them.
    if (error instanceof LlmHttpError) {
      log.error("request_error", {
        requestId,
        status: 502,
        code: "model_provider_error",
        providerStatus: error.status,
        stack: error.status >= 500 ? error.stack : undefined,
      });
      return jsonError(c, 502, "model_provider_error", `The AI model provider rejected the request: ${error.message}`, { providerStatus: error.status });
    }
    // Everything else: log detail server-side, return a generic message so internals never leak.
    log.error("request_error", {
      requestId,
      status: 500,
      code: "internal_error",
      stack: error.stack,
    });
    return jsonError(c, 500, "internal_error", "Internal server error.");
  });

  app.notFound((c) =>
    jsonError(c, 404, "not_found", `No route for ${c.req.method} ${c.req.path}.`),
  );

  return app;
}
