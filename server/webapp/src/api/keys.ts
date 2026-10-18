export const qk = {
  accounts: ["accounts"] as const,
  categories: ["categories"] as const,
  categoryGroups: ["category-groups"] as const,
  payees: ["payees"] as const,
  /** Under the payees prefix, so a ledger write refreshes it with them. */
  payeeSuggestions: ["payees", "suggestions"] as const,
  tags: ["tags"] as const,
  users: ["users"] as const,
  apiKeys: ["api-keys"] as const,
  connections: ["oauth-connections"] as const,
  adminUsers: ["admin-users"] as const,
  monthPreview: ["month-preview"] as const,
  salaryDay: ["salary-day"] as const,
  rules: ["rules"] as const,
  /** Prefix: the full key adds the payee name and notes. */
  categorySuggestion: ["category-suggestion"] as const,
};
