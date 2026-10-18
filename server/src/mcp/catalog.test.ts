import { expect, test } from "vitest";

import { tools } from "./catalog.ts";
import { makeHandler } from "./protocol.ts";

type Pin = [title: string, readOnly: boolean, destructive: boolean, idempotent: boolean, scope: "read" | "write" | null];

// Reads change nothing. Creates keyed by a retry id and absolute setters are
// idempotent; only tools that overwrite stored data are destructive.
const ANNOTATIONS: Record<string, Pin> = {
  get_context: ["Read household context", true, false, true, "read"],
  search_transactions: ["Search transactions", true, false, true, "read"],
  get_transaction: ["Read a transaction", true, false, true, "read"],
  get_overview: ["Read monthly spending and income", true, false, true, "read"],
  get_standing: ["Read where the household stands", true, false, true, "read"],
  get_net_position: ["Read balances and net position", true, false, true, "read"],
  get_budget_plan: ["Read the envelope plan", true, false, true, "read"],
  get_spending_report: ["Read the spending breakdown", true, false, true, "read"],
  get_spending_trends: ["Read spending trends", true, false, true, "read"],
  get_income_expense: ["Read income and expenses", true, false, true, "read"],
  list_upcoming_bills: ["List upcoming bills", true, false, true, "read"],
  list_payees: ["List payees", true, false, true, "read"],
  record_transaction: ["Record a transaction", false, false, true, "write"],
  correct_transaction: ["Correct a transaction", false, true, true, "write"],
  set_transaction_category: ["Set a transaction's category", false, true, true, "write"],
  set_transaction_tags: ["Replace a transaction's tags", false, true, true, "write"],
  create_transfer: ["Record a transfer", false, false, true, "write"],
  assign_budget: ["Set a category's assignment", false, true, true, "write"],
  move_budget: ["Move money between envelopes", false, false, false, "write"],
  get_statement_schema: ["Read the statement line schema", true, false, true, null],
  get_statement_coverage: ["Read statement coverage", true, false, true, "read"],
  reconcile_statement: ["Preview a statement against the ledger", true, false, true, "write"],
  confirm_statement: ["Book selected statement lines", false, false, true, "write"],
  get_statement_insights: ["Read statement insights", true, false, true, "write"],
  reconcile_account: ["Reconcile an account balance", false, false, true, "write"],
};

test("every tool's title, annotations and required scope are pinned", () => {
  expect(tools.map((item) => item.name).sort()).toEqual(Object.keys(ANNOTATIONS).sort());
  for (const item of tools) {
    const [title, readOnlyHint, destructiveHint, idempotentHint, scope] = ANNOTATIONS[item.name]!;
    expect({ title: item.title, annotations: item.annotations, scope: item.scope }, item.name).toEqual({
      title, annotations: { title, readOnlyHint, destructiveHint, idempotentHint, openWorldHint: false }, scope,
    });
  }
});

test("tools/list publishes the title and annotations, and lists only what the credential's scopes reach", async () => {
  const unreachable = async () => { throw new Error("tools/list makes no request"); };
  const list = async (scopes?: ReadonlySet<"read" | "write">) => {
    const reply = await makeHandler(unreachable, { scopes })({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as { result: { tools: Array<{ name: string; title: string; annotations: unknown }> } };
    return reply.result.tools;
  };
  const all = await list();
  expect(all).toHaveLength(tools.length);
  for (const item of all) expect(item.title, item.name).toBe(ANNOTATIONS[item.name]![0]);
  const reach = (scope: "read" | "write") => Object.entries(ANNOTATIONS).filter(([, pin]) => pin[4] === null || pin[4] === scope).map(([name]) => name).sort();
  expect((await list(new Set(["read"]))).map((item) => item.name).sort()).toEqual(reach("read"));
  expect((await list(new Set(["write"]))).map((item) => item.name).sort()).toEqual(reach("write"));
  expect((await list(new Set(["read", "write"]))).map((item) => item.name).sort()).toEqual(Object.keys(ANNOTATIONS).sort());
  expect((await list(new Set(["read"]))).filter((item) => !tools.find((tool) => tool.name === item.name)?.annotations.readOnlyHint)).toEqual([]);
});

test("a write call on a read credential is refused before any request, with what to do next", async () => {
  let requests = 0;
  const counting = async (): Promise<never> => { requests += 1; throw new Error("A refused call must not reach REST"); };
  const reply = await makeHandler(counting, { scopes: new Set(["read"]) })({
    jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "record_transaction", arguments: { id: "a", accountId: "bank", amountCents: -45000, date: "2026-10-01" } },
  }) as { result: { isError: boolean; structuredContent: Record<string, unknown> } };
  expect(requests).toBe(0);
  expect(reply.result.isError).toBe(true);
  expect(reply.result.structuredContent).toMatchObject({
    error: "refused", status: 403,
    untrustedData: { code: "insufficient_scope", requiredScope: "write", tool: "record_transaction" },
  });
  expect(reply.result.structuredContent.guidance).toMatch(/scopes read,write in Settings > API keys.*reconnect and grant write/);
});

test("money and create descriptions state the sign, the units and the retry id", () => {
  const find = (name: string) => tools.find((item) => item.name === name)!;
  for (const name of ["record_transaction", "create_transfer", "correct_transaction"]) {
    const item = find(name);
    expect(item.description, name).toMatch(/integer minor units/);
    expect(item.description, name).toMatch(/negative/);
    expect(item.description, name).toContain("-45000");
    expect(item.inputSchema.properties?.amountCents?.description, name).toMatch(/Negative means money left the account.*positive means money came in.*450 rupees spent is -45000/);
  }
  for (const name of ["record_transaction", "create_transfer"]) {
    expect(find(name).description, name).toMatch(/fresh UUIDv4/);
    expect(find(name).inputSchema.properties?.id?.description, name).toMatch(/fresh UUIDv4.*Reuse it only to retry/);
  }
  expect(find("record_transaction").inputSchema.properties?.categoryHintId).toMatchObject({ type: "string" });
  expect(find("create_transfer").inputSchema.properties?.categoryHintId).toBeUndefined();
  expect(find("correct_transaction").inputSchema.properties?.categoryHintId).toBeUndefined();
  for (const name of ["get_spending_report", "get_spending_trends", "get_income_expense"]) {
    expect(find(name).description, name).toMatch(/Use for .*Not for /);
    expect(find(name).description, name).toMatch(/YYYY-MM household months; amounts are integer minor units of the plan currency/);
  }
  expect(find("get_overview").inputSchema.properties).not.toHaveProperty("period");
  expect(find("get_overview").inputSchema.properties).toHaveProperty("month");
  expect(find("get_budget_plan").description).toMatch(/period\.startDate to period\.endDate/);
  expect(find("reconcile_statement").inputSchema.properties?.lines?.description).toMatch(/at most 200 lines.*100,000-character.*web Import page/);
});
