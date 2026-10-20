import { z } from "zod";

/** `read` reaches every GET, `write` every change, verdicts included: a `write` key acts like its owner. The MCP adapter, not a scope, keeps agents from verdicts. */
export const SCOPES = ["read", "write"] as const;
export type Scope = (typeof SCOPES)[number];

export const scopeField = z.enum(SCOPES);
export const scopeListField = z
  .array(scopeField)
  .min(1)
  .refine((scopes) => new Set(scopes).size === scopes.length, "scopes must not repeat");

/** API routes a key can reach, keyed as Hono registers them. A route missing here is refused for keys; `scopes.test.ts` fails on an unlisted route. */
export const ROUTE_SCOPES: Readonly<Record<string, Scope>> = {
  "GET /api/v1/accounts": "read",
  "POST /api/v1/accounts": "write",
  "PATCH /api/v1/accounts/:id": "write",
  "POST /api/v1/accounts/:id/reconcile": "write",
  "POST /api/v1/accounts/:id/balance": "write",
  "DELETE /api/v1/accounts/:id": "write",

  "GET /api/v1/category-groups": "read",
  "POST /api/v1/category-groups": "write",
  "DELETE /api/v1/category-groups/:id": "write",
  "GET /api/v1/categories": "read",
  "POST /api/v1/categories": "write",
  "PATCH /api/v1/categories/:id": "write",
  "DELETE /api/v1/categories/:id": "write",
  "GET /api/v1/payees": "read",
  "GET /api/v1/payees/suggestions": "read",
  "GET /api/v1/tags": "read",
  "POST /api/v1/tags": "write",

  "GET /api/v1/transactions/:id": "read",
  "GET /api/v1/transactions/search": "read",
  "GET /api/v1/transactions/export.csv": "read",
  "GET /api/v1/transactions/suggest-category": "read",
  "POST /api/v1/transactions": "write",
  "PATCH /api/v1/transactions/:id": "write",
  "DELETE /api/v1/transactions/:id": "write",
  "PUT /api/v1/transactions/:id/tags": "write",
  "POST /api/v1/transactions/:id/convert-to-transfer": "write",

  "GET /api/v1/budget/plan": "read",
  "GET /api/v1/budget/month-ahead": "read",
  "GET /api/v1/standing": "read",
  "POST /api/v1/budget/assign": "write",
  "POST /api/v1/budget/move": "write",
  "PUT /api/v1/budget/targets/:categoryId": "write",
  "DELETE /api/v1/budget/targets/:categoryId": "write",
  "GET /api/v1/budget/auto-assign": "read",
  "POST /api/v1/budget/auto-assign": "write",
  "GET /api/v1/budget/goals": "read",
  "GET /api/v1/budget/sweep": "read",
  "POST /api/v1/budget/sweep": "write",

  "GET /api/v1/recurrences": "read",
  "POST /api/v1/recurrences": "write",
  "PATCH /api/v1/recurrences/:id": "write",
  "DELETE /api/v1/recurrences/:id": "write",

  "GET /api/v1/reports/period": "read",
  "GET /api/v1/reports/history": "read",
  "GET /api/v1/net-position": "read",
  "GET /api/v1/reports/recurring": "read",
  "GET /api/v1/reports/merchants": "read",
  "GET /api/v1/reports/pace": "read",
  "GET /api/v1/reports/card-cycles": "read",
  "GET /api/v1/reports/card-costs": "read",
  "GET /api/v1/reports/breakdown": "read",
  "GET /api/v1/reports/trends": "read",
  "GET /api/v1/reports/income-expense": "read",
  "GET /api/v1/reports/net-worth": "read",
  "GET /api/v1/reports/age-of-money": "read",
  "GET /api/v1/overview": "read",
  "GET /api/v1/month": "read",
  "GET /api/v1/users": "read",
  "GET /api/v1/users/me": "read",
  "GET /api/v1/currencies/:code": "read",
  "GET /api/v1/settings/salary-day": "read",
  "PUT /api/v1/settings/salary-day": "write",

  "GET /api/v1/rules": "read",
  "GET /api/v1/rules/export": "read",
  "POST /api/v1/rules": "write",
  "POST /api/v1/rules/import": "write",
  "PATCH /api/v1/rules/:id": "write",
  "DELETE /api/v1/rules/:id": "write",

  // Drafts only, but each call spends the model budget, so reading is not enough.
  "POST /api/v1/ai/quick-entry/parse": "write",
  "POST /api/v1/ai/transcribe": "write",
  "POST /api/v1/ai/rule-proposals": "write",
  "POST /api/v1/ai/category-suggestions": "write",

  "POST /api/v1/sms/ingest": "write",
  "GET /api/v1/captures": "read",
  "GET /api/v1/captures/:id": "read",
  "POST /api/v1/captures/:id/reparse": "write",
  "POST /api/v1/captures/:id/confirm": "write",
  "POST /api/v1/captures/:id/dismiss": "write",

  "GET /api/v1/import/coverage": "read",
  "POST /api/v1/import/reconcile": "write",
  "POST /api/v1/import/insights": "write",
  "POST /api/v1/import/confirm": "write",
  "POST /api/v1/import/statements": "write",

  // Key management changes what may reach the ledger, so listing is `write` too.
  "GET /api/v1/keys": "write",
  "POST /api/v1/keys": "write",
  "DELETE /api/v1/keys/:id": "write",
};

/** Session-only routes: an API key has no session and is refused. */
export const SESSION_ROUTES: ReadonlySet<string> = new Set([
  "POST /api/v1/auth/logout-everywhere",
  "PUT /api/v1/users/me/password",
  "GET /api/v1/admin/users",
  "POST /api/v1/admin/users",
  "PATCH /api/v1/admin/users/:id",
  "POST /api/v1/admin/users/:id/password",
  "POST /api/v1/oauth/continue",
  "POST /api/v1/oauth/consent/describe",
  "POST /api/v1/oauth/consent",
  "GET /api/v1/oauth/connections",
  "DELETE /api/v1/oauth/connections/:clientId",
  // Assistant tools act with the person's session rights; keys and agents use the MCP adapter.
  "POST /api/v1/assistant/chat",
]);
