import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// Money is integer minor units, dates YYYY-MM-DD text, timestamps epoch ms.

const now = sql`(unixepoch() * 1000)`;

// The plan currency is locked on first boot: stored amounts mean something only with it, so an env change must never reinterpret a ledger.
export const settings = sqliteTable("settings", {
  id: text("id").primaryKey(),
  currencyCode: text("currency_code").notNull(),
  // 1 is the calendar month.
  salaryDay: integer("salary_day").notNull().default(1),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [
  check("settings_salary_day_valid", sql`${t.salaryDay} BETWEEN 1 AND 28`),
]);

// Digits freeze per currency when a code first enters the ledger: a runtime's Intl data must never reinterpret stored integers.
export const currencies = sqliteTable("currencies", {
  code: text("code").primaryKey(),
  minorDigits: integer("minor_digits").notNull(),
  createdAt: integer("created_at").notNull().default(now),
});

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("checking"),
  // NULL is the plan currency, which settings locks. Read through accountCurrency().
  currencyCode: text("currency_code"),
  openingBalanceCents: integer("opening_balance_cents").notNull().default(0),
  // Plan-currency value of a foreign account's opening balance; NULL on a plan-currency account.
  openingBalancePlanOverrideCents: integer("opening_balance_plan_override_cents"),
  // The override, else the balance. Generated so a writer cannot forget it.
  openingBalancePlanCents: integer("opening_balance_plan_cents").notNull()
    .generatedAlwaysAs(sql`COALESCE(opening_balance_plan_override_cents, opening_balance_cents)`, { mode: "virtual" }),
  reconciledBalanceCents: integer("reconciled_balance_cents"),
  reconciledAt: integer("reconciled_at"),
  onBudget: integer("on_budget", { mode: "boolean" }).notNull().default(true),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  // Validated at the route. NULL means the household shares it.
  ownerUserId: text("owner_user_id"),
  // Credit card billing days. A day past the month's length means its last day.
  statementDay: integer("statement_day"),
  paymentDueDay: integer("payment_due_day"),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  check("accounts_kind_valid", sql`${t.kind} IN ('savings', 'checking', 'credit_card', 'cash', 'wallet', 'loan', 'asset', 'liability')`),
  check("accounts_statement_day_valid", sql`${t.statementDay} BETWEEN 1 AND 31`),
  check("accounts_payment_due_day_valid", sql`${t.paymentDueDay} BETWEEN 1 AND 31`),
]);

export const categoryGroups = sqliteTable("category_groups", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  isIncome: integer("is_income", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  groupId: text("group_id").notNull(),
  color: integer("color"),
  icon: text("icon"),
  hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Who produced a row. `transfer` is a synthetic card leg, `reconcile` a
// balance adjustment, `recurrence` a booked schedule.
export const TRANSACTION_ORIGINS = ["manual", "sms", "statement", "mcp", "transfer", "reconcile", "recurrence"] as const;
export type TransactionOrigin = (typeof TRANSACTION_ORIGINS)[number];

export const transactions = sqliteTable(
  "transactions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    categoryId: text("category_id"),
    // No payee entity: the payee list is the distinct names in this column.
    payeeName: text("payee_name"),
    // What the bank holds, in the account's currency.
    amountCents: integer("amount_cents").notNull(),
    // Plan-currency value of a foreign-account row, fixed at write. NULL on a plan-currency account.
    planAmountOverrideCents: integer("plan_amount_override_cents"),
    // What the plan counts: the override, else the amount. Generated so every aggregate reads one column.
    planAmountCents: integer("plan_amount_cents").notNull()
      .generatedAlwaysAs(sql`COALESCE(plan_amount_override_cents, amount_cents)`, { mode: "virtual" }),
    date: text("date").notNull(),
    // When it happened; SMS rows use the original received time, not import time.
    occurredAt: integer("occurred_at"),
    notes: text("notes"),
    cleared: integer("cleared", { mode: "boolean" }).notNull().default(false),
    // Set when an account reconcile confirms a cleared row; reconciled rows are frozen (PATCH/DELETE 409 unless force) and skipped by import matching.
    reconciled: integer("reconciled", { mode: "boolean" })
      .notNull()
      .default(false),
    origin: text("origin", { enum: TRANSACTION_ORIGINS }).notNull().default("manual"),
    // THE source identity: the id the producer knows the row by (SMS bank reference or content hash, statement line hash, CSV FITID). NULL for a typed row.
    // Account-scoped, it drives import dedupe and retried ingestion; a claimed SMS row is not an unclaimed fuzzy match.
    originRef: text("origin_ref"),
    transferAccountId: text("transfer_account_id"),
    transferGroupId: text("transfer_group_id"),
    // Booking facts are ANNOTATIONS (ANNOTATION_FIELDS in transactions/annotations.ts): a reconciled row must accept them because a reference arrives long after the statement settled. None changes what the row is worth.
    //
    // PNR, booking id or confirmation number, e.g. `FZ4R4P`; searchable.
    bookingReference: text("booking_reference"),
    // Key of the source document, e.g. `QLSSHHND`. Not a Drive/Paperless URL: those leak storage layout and rot.
    documentReference: text("document_reference"),
    // A count of points, NOT money: no exchange rate exists and inventing one would fabricate a number.
    rewardPointsUsed: integer("reward_points_used"),
    // What a merchant showed in another currency: an annotation, unsigned minor units of `originalCurrency`, never added to a total. Both or neither.
    originalAmountCents: integer("original_amount_cents"),
    originalCurrency: text("original_currency"),
    createdAt: integer("created_at").notNull().default(now),
    updatedAt: integer("updated_at").notNull().default(now),
  },
  (t) => ({
    // Reports and listings filter by date and account; (date, occurred_at) also serves date alone.
    byDateOccurred: index("idx_tx_date_occurred").on(t.date, t.occurredAt),
    byAccountDate: index("idx_tx_account_date").on(t.accountId, t.date),
    byCategory: index("idx_tx_category").on(t.categoryId),
    byTransferGroup: index("idx_tx_transfer_group").on(t.transferGroupId)
      .where(sql`transfer_group_id IS NOT NULL`),
    // A source id is claimed once PER ACCOUNT, across origins. Partial, so manual rows stay unconstrained.
    // Not global: origin_ref is opaque to this server and a bank reference names BOTH transfer legs, so a global
    // constraint would make a legitimate second row unwritable.
    // `originRef` leads so it also serves the cross-account hint read in `routes/sms.ts`.
    byOriginRef: uniqueIndex("idx_tx_origin_ref")
      .on(t.originRef, t.accountId)
      .where(sql`origin_ref IS NOT NULL`),
    validOrigin: check("transactions_origin_valid", sql`${t.origin} IN ${sql.raw(`(${TRANSACTION_ORIGINS.map((o) => `'${o}'`).join(", ")})`)}`),
  }),
);

// Captured bank text is shared household evidence. A booked or linked capture keeps its status when its row is deleted,
// so the same message from a second phone does not book again.
// pending: not parsed yet. unreadable: needs a person to add it. linked: matched a stored row. confirmed: booked a row.
export const CAPTURE_STATUSES = ["pending", "unreadable", "linked", "confirmed"] as const;
export type CaptureStatus = (typeof CAPTURE_STATUSES)[number];

export const smsCaptures = sqliteTable("sms_captures", {
  id: text("id").primaryKey(),
  sender: text("sender").notNull(),
  body: text("body").notNull(),
  receivedAt: integer("received_at").notNull(),
  capturedBy: text("captured_by"),
  // Identity is message content, not the bank reference: both legs of a transfer may print the same one.
  sourceRef: text("source_ref").notNull().unique(),
  status: text("status", { enum: CAPTURE_STATUSES }).notNull(),
  parseHint: text("parse_hint"),
  draftJson: text("draft_json"),
  parseError: text("parse_error"),
  transactionId: text("transaction_id").references(() => transactions.id, { onDelete: "set null" }),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => ({
  byStatus: index("idx_sms_captures_status").on(t.status),
  byTransaction: index("idx_sms_captures_transaction_id").on(t.transactionId),
}));

export type SmsCapture = typeof smsCaptures.$inferSelect;

export const tags = sqliteTable(
  "tags",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    color: integer("color"),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => ({
    byName: uniqueIndex("idx_tag_name").on(sql`lower(${t.name})`),
  }),
);

export const transactionTags = sqliteTable(
  "transaction_tags",
  {
    transactionId: text("transaction_id").notNull(),
    tagId: text("tag_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.transactionId, t.tagId] })],
);

// Server-owned rules engine. triggerPayload is JSON [{field, op, value}], actionPayload JSON [{type, value}].
// triggerType is 'user' or 'learned'; stage runs 'pre' (payee normalization), 'main' (categorization), then 'post';
// lower priority runs first within a stage.
export const rules = sqliteTable("rules", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  stage: text("stage").notNull().default("main"),
  priority: integer("priority").notNull().default(100),
  triggerType: text("trigger_type").notNull(),
  triggerPayload: text("trigger_payload").notNull(),
  actionPayload: text("action_payload").notNull(),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
});

// Rollover is derived (budget/rollover.ts), never stored.
export const budgets = sqliteTable(
  "budgets",
  {
    categoryId: text("category_id").notNull(),
    month: text("month").notNull(),
    assignedCents: integer("assigned_cents").notNull(),
  },
  (t) => [primaryKey({ columns: [t.categoryId, t.month] })],
);

// One funding target per envelope; it never moves money. `kind` picks the columns (shapes in src/budget/targets.ts):
//   monthly  behavior set_aside|refill, dueDay 1..31 or NULL for the last day
//   weekly   behavior set_aside|refill, dueDay 0..6 (Sunday = 0)
//   by_date  behavior NULL, dueDate YYYY-MM-DD, repeatMonths NULL or 1..120
export const categoryTargets = sqliteTable("category_targets", {
  categoryId: text("category_id").primaryKey(),
  kind: text("kind").notNull(),
  behavior: text("behavior"),
  amountCents: integer("amount_cents").notNull(),
  dueDay: integer("due_day"),
  dueDate: text("due_date"),
  repeatMonths: integer("repeat_months"),
  updatedAt: integer("updated_at").notNull().default(now),
});

export const recurrences = sqliteTable(
  "recurrences",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    categoryId: text("category_id"),
    payeeName: text("payee_name"),
    amountCents: integer("amount_cents").notNull(),
    notes: text("notes"),
    cadence: text("cadence").notNull(),
    interval: integer("interval").notNull().default(1),
    nextDate: text("next_date").notNull(),
    anchorDay: integer("anchor_day"), // day-of-month anchor for monthly/yearly
    createdAt: integer("created_at").notNull().default(now),
    updatedAt: integer("updated_at").notNull().default(now),
  },
  (t) => [
    check(
      "recurrences_interval_supported",
      sql`${t.interval} between 1 and 12`,
    ),
  ],
);

export type Account = typeof accounts.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type Tag = typeof tags.$inferSelect;
export type TransactionTag = typeof transactionTags.$inferSelect;
export type Rule = typeof rules.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
// Owned by better-auth (src/auth/sessions.ts); property names are its field names. `username` is stored lowercase.
// `email` is a placeholder the library requires. Stored rows name the user id (`owner_user_id`, `captured_by`).
export const authUsers = sqliteTable("auth_users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  username: text("username").notNull().unique(),
  role: text("role", { enum: ["admin", "member"] }).notNull().default("admin"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// `token` is the random session id that the signed cookie carries.
export const authSessions = sqliteTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("idx_auth_sessions_user_id").on(t.userId)],
);

// The password is on the "credential" account row as an argon2id PHC string; OAuth columns stay NULL (no social providers).
export const authAccounts = sqliteTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("idx_auth_accounts_user_id").on(t.userId),
    uniqueIndex("idx_auth_accounts_provider").on(t.providerId, t.accountId),
  ],
);

// The library requires this table; it stays empty because email verification and reset are off.
export const authVerifications = sqliteTable(
  "auth_verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("idx_auth_verifications_identifier").on(t.identifier)],
);

// Owned by better-auth's API Key plugin (src/auth/sessions.ts), which stores only a key hash. `reference_id` is the acting user.
// `permissions` holds our scopes under one resource, `{"worthnook": ["read", ...]}`. A revoked key stays with `enabled` false
// so its name and last use remain inspectable.
export const authApiKeys = sqliteTable(
  "auth_api_keys",
  {
    id: text("id").primaryKey(),
    configId: text("config_id").notNull().default("default"),
    name: text("name"),
    start: text("start"),
    referenceId: text("reference_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    prefix: text("prefix"),
    key: text("key").notNull(),
    refillInterval: integer("refill_interval"),
    refillAmount: integer("refill_amount"),
    lastRefillAt: integer("last_refill_at", { mode: "timestamp_ms" }),
    enabled: integer("enabled", { mode: "boolean" }).default(true),
    rateLimitEnabled: integer("rate_limit_enabled", { mode: "boolean" }).default(true),
    rateLimitTimeWindow: integer("rate_limit_time_window"),
    rateLimitMax: integer("rate_limit_max"),
    requestCount: integer("request_count").default(0),
    remaining: integer("remaining"),
    lastRequest: integer("last_request", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    permissions: text("permissions"),
    metadata: text("metadata"),
  },
  (t) => [
    index("idx_auth_api_keys_config_id").on(t.configId),
    index("idx_auth_api_keys_reference_id").on(t.referenceId),
    uniqueIndex("idx_auth_api_keys_key").on(t.key),
  ],
);

// Owned by better-auth's OAuth Provider plugin (src/auth/oauth.ts), plugin 1.7.7 fields and migration rules: NOT NULL unless
// the plugin marks it optional, references without their own rule cascade, lists and JSON are JSON text.
export const authOAuthClients = sqliteTable(
  "auth_oauth_clients",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: integer("disabled", { mode: "boolean" }),
    skipConsent: integer("skip_consent", { mode: "boolean" }),
    enableEndSession: integer("enable_end_session", { mode: "boolean" }),
    subjectType: text("subject_type"),
    scopes: text("scopes"),
    clientCredentialsScopes: text("client_credentials_scopes"),
    userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts"),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris"),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: integer("backchannel_logout_session_required", { mode: "boolean" }),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types"),
    responseTypes: text("response_types"),
    requirePKCE: integer("require_pkce", { mode: "boolean" }),
    dpopBoundAccessTokens: integer("dpop_bound_access_tokens", { mode: "boolean" }),
    referenceId: text("reference_id"),
    metadata: text("metadata"),
  },
  (t) => [index("idx_auth_oauth_clients_user_id").on(t.userId)],
);

export const authOAuthResources = sqliteTable("auth_oauth_resources", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes"),
  customClaims: text("custom_claims"),
  dpopBoundAccessTokensRequired: integer("dpop_bound_access_tokens_required", { mode: "boolean" }),
  disabled: integer("disabled", { mode: "boolean" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  policyVersion: integer("policy_version"),
  metadata: text("metadata"),
});

export const authOAuthClientResources = sqliteTable(
  "auth_oauth_client_resources",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().references(() => authOAuthClients.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id").notNull().references(() => authOAuthResources.identifier, { onDelete: "cascade" }),
    metadata: text("metadata"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("idx_auth_oauth_client_resources_client_id").on(t.clientId),
    index("idx_auth_oauth_client_resources_resource_id").on(t.resourceId),
  ],
);

export const authOAuthRefreshTokens = sqliteTable(
  "auth_oauth_refresh_tokens",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull().references(() => authOAuthClients.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => authSessions.id, { onDelete: "set null" }),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    revoked: integer("revoked", { mode: "timestamp_ms" }),
    rotatedAt: integer("rotated_at", { mode: "timestamp_ms" }),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: integer("rotation_replay_expires_at", { mode: "timestamp_ms" }),
    authTime: integer("auth_time", { mode: "timestamp_ms" }),
    confirmation: text("confirmation"),
    scopes: text("scopes").notNull(),
  },
  (t) => [
    index("idx_auth_oauth_refresh_tokens_client_id").on(t.clientId),
    index("idx_auth_oauth_refresh_tokens_session_id").on(t.sessionId),
    index("idx_auth_oauth_refresh_tokens_user_id").on(t.userId),
    index("idx_auth_oauth_refresh_tokens_authorization_code_id").on(t.authorizationCodeId),
  ],
);

export const authOAuthAccessTokens = sqliteTable(
  "auth_oauth_access_tokens",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull().references(() => authOAuthClients.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => authSessions.id, { onDelete: "set null" }),
    userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    refreshId: text("refresh_id").references(() => authOAuthRefreshTokens.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    revoked: integer("revoked", { mode: "timestamp_ms" }),
    confirmation: text("confirmation"),
    scopes: text("scopes").notNull(),
  },
  (t) => [
    index("idx_auth_oauth_access_tokens_client_id").on(t.clientId),
    index("idx_auth_oauth_access_tokens_session_id").on(t.sessionId),
    index("idx_auth_oauth_access_tokens_user_id").on(t.userId),
    index("idx_auth_oauth_access_tokens_authorization_code_id").on(t.authorizationCodeId),
    index("idx_auth_oauth_access_tokens_refresh_id").on(t.refreshId),
  ],
);

export const authOAuthConsents = sqliteTable(
  "auth_oauth_consents",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().references(() => authOAuthClients.clientId, { onDelete: "cascade" }),
    userId: text("user_id").references(() => authUsers.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources"),
    requestedUserInfoClaims: text("requested_user_info_claims"),
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("idx_auth_oauth_consents_client_id").on(t.clientId),
    index("idx_auth_oauth_consents_user_id").on(t.userId),
  ],
);

export const authOAuthClientAssertions = sqliteTable("auth_oauth_client_assertions", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});
