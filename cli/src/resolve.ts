import { apiRequest } from "./api.ts";
import type { CliConfig } from "./config.ts";
import { UsageError } from "./flags.ts";

export interface Account {
  id: string;
  name: string;
  kind: string;
  openingBalanceCents: number;
  openingBalancePlanCents: number;
  archived: boolean;
  sortOrder: number;
}

export interface Category {
  id: string;
  name: string;
  groupId: string;
}

export interface Payee {
  name: string;
  useCount: number;
}

export async function listAccounts(config: CliConfig): Promise<Account[]> {
  const data = await apiRequest<{ accounts: Account[] }>(config, "/accounts");
  return data.accounts;
}

export async function listCategories(config: CliConfig): Promise<Category[]> {
  const data = await apiRequest<{ categories: Category[] }>(
    config,
    "/categories",
  );
  return data.categories;
}

/** Most-used payees, capped by the server at 500. With `query`, only names containing it. */
export async function listPayees(config: CliConfig, query?: string): Promise<Payee[]> {
  const data = await apiRequest<{ payees: Payee[] }>(config, "/payees", query === undefined ? {} : { query: { query } });
  return data.payees;
}

/** Resolves by exact id, then exact name, then unique name prefix. Throws when ambiguous or missing. */
export function resolveByName<T extends { id: string; name: string }>(
  rows: T[],
  query: string,
  label: string,
): T {
  const byId = rows.find((r) => r.id === query);
  if (byId) return byId;

  const lower = query.toLowerCase();
  const exact = rows.filter((r) => r.name.toLowerCase() === lower);
  if (exact.length === 1) return exact[0]!;

  const prefix = rows.filter((r) => r.name.toLowerCase().startsWith(lower));
  if (prefix.length === 1) return prefix[0]!;
  if (prefix.length > 1) {
    const names = prefix.map((r) => r.name).join(", ");
    throw new UsageError(
      `Ambiguous ${label} "${query}": matches ${names}. Be more specific.`,
    );
  }
  throw new UsageError(`No ${label} matching "${query}".`);
}

/** An unknown name creates a new payee. An exact case-insensitive match reuses the stored spelling. */
export function payeeField(
  payees: Payee[],
  query: string,
): { payeeName: string } | Record<string, never> {
  if (query.length === 0) return {};
  const lower = query.toLowerCase();
  const exact = payees.find((p) => p.name.toLowerCase() === lower);
  return { payeeName: exact?.name ?? query };
}
