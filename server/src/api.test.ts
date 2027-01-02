import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { createApp } from "./app.ts";
import { migratedTestDb } from "./db/test_database.ts";
import { chatJson } from "./llm/client.ts";

import { applyInput, comparisonResult, planPreview } from "./planning.ts";
import { send, testApp, testConfig } from "./test_support.ts";

vi.mock("./llm/client.ts", async importOriginal => ({
  ...(await importOriginal<typeof import("./llm/client.ts")>()), chatJson: vi.fn(),
}));

test("the published HTTP contract covers every mounted product route", async () => {
  const { app } = testApp({ requireAuth: true });
  const { body, status } = await send(app, "GET", "/api/v1/openapi.json");
  expect(status).toBe(200);
  expect(body.openapi).toBe("3.1.0");
  const operations = app.routes.filter(r => r.path.startsWith("/api/v1/") && r.method !== "ALL" &&
    !r.path.includes("*") && !["/api/v1/mcp", "/api/v1/mcp/read-only", "/api/v1/mcp/add", "/api/v1/openapi.json"].includes(r.path));
  for (const { method, path } of operations) {
    expect(body.paths[path.replace(/:(\w+)/g, "{$1}")]?.[method.toLowerCase()]?.operationId, method + " " + path).toBeTruthy();
  }
  const post = body.paths["/api/v1/transactions"].post;
  expect(post.requestBody.content["application/json"].schema.required).toEqual(["accountId", "amountCents", "date"]);
  expect(post.responses["201"]).toBeTruthy();
  expect(body.paths["/api/v1/budget/assign"].post.operationId).toBe("assign_budget");
  expect(post.requestBody.required).toBe(true);
  expect(body.paths["/api/v1/bills/{id}/mark-paid"].post.requestBody.required).toBe(false);
});

async function connect(app: ReturnType<typeof createApp>, suffix = "") {
  const { body, headers } = await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "local fixture password" });
  const url = new URL("http://localhost/api/v1/mcp" + suffix);
  const owner = { authorization: "Bearer " + body.token };
  let auth = owner;
  if (suffix) {
    const login = await send(app, "POST", "/api/v1/auth/login", {
      username: "owner", password: "local fixture password", scope: "read-only",
    });
    expect(login.status).toBe(200);
    expect(login.headers.get("set-cookie")).toBeNull();
    auth = { authorization: "Bearer " + login.body.token };
    expect((await send(app, "POST", url.pathname, {}, owner)).status).toBe(403);
  }
  expect((await send(app, "POST", url.pathname, {})).status).toBe(401);
  expect((await send(app, "POST", url.pathname, {}, { cookie: headers.get("set-cookie")! })).status).toBe(401);
  for (const method of ["GET", "DELETE"]) {
    const response = await app.request(url, { method, headers: auth });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  }
  const client = new Client({ name: "contract-test", version: "1" });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: auth }, fetch: async (input, init) => app.request(new Request(String(input), init)),
  });
  await client.connect(transport);
  return { client, transport, auth, owner };
}

test("every ledger tool works through the same authenticated HTTP contract", async () => {
  const { app } = testApp({ requireAuth: true });
  const { client, auth } = await connect(app);
  try {
    const { tools } = await client.listTools();
    const spec = (await send(app, "GET", "/api/v1/openapi.json")).body;
    const expected = Object.entries<Record<string, { operationId: string }>>(spec.paths)
      .filter(([path]) => !path.includes("/auth/") && !path.startsWith("/api/v1/tokens") && !path.startsWith("/api/v1/expenses") && !path.includes("/ai/") && !path.endsWith("/health") && !path.endsWith("/events") && path !== "/api/v1/app")
      .flatMap(([, methods]) => Object.values(methods).map(op => op.operationId));
    expect(tools.map(tool => tool.name).sort()).toEqual([...expected, "read_skill"].sort());
    const resultSchema = spec.paths["/api/v1/budget/snapshot"].get.responses["200"].content["application/json"].schema;
    expect(resultSchema.properties.bills.items.required).toContain("categoryId");
    expect(tools.find(t => t.name === "budget_snapshot")?.outputSchema?.required).toEqual(resultSchema.required);
    expect(tools.find(t => t.name === "delete_account")?.annotations?.destructiveHint).toBe(true);
    const remaining = new Set(expected);
    async function call(name: string, args: Record<string, unknown> = {}, error = false) {
      const result = await client.callTool({ name, arguments: args });
      expect(Boolean(result.isError), name + " " + JSON.stringify(result.content).slice(0, 200)).toBe(error);
      if (!error) remaining.delete(name);
      return result.structuredContent;
    }
    const read = async (path: string) => (await send(app, "GET", "/api/v1/" + path, undefined, auth)).body;
    const { today, month } = await read("bootstrap");
    await call("bootstrap_ledger", { body: { id: crypto.randomUUID(),
      categoryGroups: [{ key: "sip", name: "SIP", isInvesting: true }],
      accounts: [{ key: "bank", name: "Bank", openingBalanceCents: 1000000 }] } });
    expect((await read("category-groups")).groups).toMatchObject([{ name: "SIP", isInvesting: true }]);
    await call("create_account", { body: { name: "Card", kind: "credit_card" } });
    const { accounts } = await read("accounts");
    const accountId = accounts.find((a: { name: string }) => a.name === "Bank").id;
    const card = accounts.find((a: { name: string }) => a.name === "Card").id;
    await call("cash_flow", { accountId });
    const statement = z.object({ revision: z.string(), clearedBalanceCents: z.int() })
      .parse(await call("review_account", { id: accountId }));
    await call("reconcile_account", { id: accountId, body: { revision: statement.revision,
      statementBalanceCents: statement.clearedBalanceCents, transactionIds: [] } });
    await call("update_account", { id: accountId, body: { name: "Current account" } });
    await call("create_category_group", { body: { name: "Expenses" } });
    const groupId = (await read("category-groups")).groups[0].id;
    await call("update_category_group", { id: groupId, body: { name: "Bills" } });
    await call("move_category_group", { id: groupId, body: { beforeId: null } });
    await call("create_category", { body: { name: "Phone", groupId } });
    const categoryId = (await read("categories")).categories.find((c: { name: string }) => c.name === "Phone").id;
    await call("update_category", { id: categoryId, body: { name: "Phone and internet" } });
    await call("move_category", { id: categoryId, body: { beforeId: null } });
    const proposal = { month, scenario: { kind: "purchase", categoryId, amountCents: 2000 } };
    const preview = planPreview.parse(await call("preview_plan", { body: proposal }));
    expect(preview).toMatchObject({ canApply: true, readyAfterCents: 998000 });
    const comparison = comparisonResult.parse(await call("compare_plans", { body: { month, options: [
      { name: "Monthly", scenario: proposal.scenario }, { name: "Annual", scenario: { ...proposal.scenario, months: 12 } },
    ] } }));
    expect(comparison.options[0]!.preview).toEqual(preview);
    expect(comparison.options[1]!.preview.readyAfterCents).toBe(976000);
    const request = { body: { ...proposal, revision: preview.revision } };
    const applied = z.object({ undo: applyInput }).parse(await call("apply_plan", request));
    await call("apply_plan", request, true);
    await call("apply_plan", { body: applied.undo });
    // Agents get the changed category and totals. HTTP still returns the whole plan.
    const reply = await call("assign_budget", { body: { month, categoryId, assignedCents: 80000 } });
    expect(Object.keys(reply!)).toEqual(["month", "readyToAssign", "targetsNeededCents", "underfundedCents", "categories"]);
    expect(reply).toMatchObject({ month, readyToAssign: 920000, categories: [{ categoryId, assignedCents: 80000 }] });
    expect((await send(app, "POST", "/api/v1/budget/assign", { month, categoryId, assignedCents: 80000 }, auth)).body.groups).toBeDefined();
    await call("move_budget", { body: { month, fromCategoryId: null, toCategoryId: categoryId, amountCents: 1200 } });
    await call("set_target", { categoryId, body: { month, target: { kind: "monthly", behavior: "refill", amountCents: 85000, dueDay: 12 } } });
    const goal = { kind: "monthly", behavior: "refill", amountCents: 85000, dueDay: 12 };
    expect(await call("set_targets", { body: { month, targets: [{ categoryId, target: goal }] } }))
      .toMatchObject({ underfundedCents: 3800, categories: [{ categoryId, target: goal, status: "underfunded" }] });
    await call("set_targets", { body: { month, targets: [{ categoryId: "gone", target: goal }] } }, true);
    await call("preview_auto_assign", { month });
    await call("auto_assign", { body: { month, strategy: "underfunded", categoryIds: [categoryId] } });

    await call("create_bill", { body: { accountId, categoryId, name: "Mobile", amountCents: -64900, nextDueDate: today, cadence: "monthly" } });
    const { id } = (await read("bills")).bills[0];
    await call("update_bill", { id, body: { autopay: true } });
    const payment = { id: crypto.randomUUID(), accountId, categoryId, date: today, amountCents: -69900, payeeName: "Mobile" };
    await call("create_transaction", { body: { ...payment, extra: true } }, true);
    await call("create_transaction", { body: payment });
    await call("create_transaction", { body: payment }, true);
    await call("bulk_update_transactions", { body: { transactionIds: [payment.id], patch: { cleared: false } } });
    await call("update_transaction", { id: payment.id, body: { notes: "Telephone" } });
    expect(await call("bills_summary", { month })).toMatchObject({ dueSoon: [{ paymentOptions: [{ id: payment.id }] }] });
    await call("mark_bill_paid", { id, body: {} }, true);
    const link = { id, body: { transactionId: payment.id, dueDate: today } };
    await call("mark_bill_paid", link);
    await call("mark_bill_paid", link);
    expect(await call("get_transaction", { id: payment.id })).toMatchObject({ transaction: { recurrenceId: id } });
    expect(await call("payee_category", { payee: "mobile" })).toEqual({ categoryId });
    expect(await call("get_account", { id: accountId })).toMatchObject({ account: { balanceCents: 930100 } });
    expect(await call("search_transactions", { accountId: [accountId, card] })).toMatchObject({ transactions: [payment] });
    expect(await call("preview_delete_transaction", { id: payment.id })).toEqual({ removedIds: [payment.id], dueAgain: [{ billId: id, name: "Mobile", dueDate: today }] });
    const { bill } = z.object({ bill: z.object({ nextDueDate: z.string() }) }).parse(await call("update_bill", { id, body: { autopay: false } }));
    await call("skip_bill", { id, body: { dueDate: bill.nextDueDate } });
    const transfer = crypto.randomUUID();
    await call("create_transaction", { body: { id: transfer, date: today, accountId, payeeName: "Repayment", amountCents: -10000 } });
    await call("convert_to_transfer", { id: transfer, body: { counterpartAccountId: card } });
    await call("update_settings", { body: { salaryDay: 1 } });
    await call("period_report", { startDate: today, endDate: today });
    await call("spending_places", { startDate: today, endDate: today });
    expect(await call("read_receipt", { body: { text: "Zepto\nTotal 340.00" } })).toMatchObject({ amountCents: 34000, payeeName: "Zepto" });
    await call("spending_breakdown", { accountId: [accountId, card], categoryId: [categoryId] });
    const { report } = await call("create_saved_report", { body: { name: "Phone", filters: { categoryId: [categoryId] } } }) as { report: { id: string } };
    await call("create_saved_report", { body: { name: "phone", filters: {} } }, true);
    await call("update_saved_report", { id: report.id, body: { name: "Phone bills" } });
    expect(await call("list_saved_reports")).toMatchObject({ reports: [{ name: "Phone bills", spendingCents: 69900, count: 1 }] });
    expect(await call("read_saved_report", { id: report.id })).toMatchObject({ gone: [], totals: { spendingCents: 69900, largest: [{ id: payment.id }] } });
    await call("delete_saved_report", { id: report.id });
    await call("bulk_update_transactions", { body: { transactionIds: [payment.id], patch: { addTags: ["phone"] } } });
    expect(await call("tag_matching_transactions", { body: { filters: { tag: "phone" }, count: 1, addTags: ["Bills"] } })).toMatchObject({ count: 1, changedCount: 1 });
    await call("tag_matching_transactions", { body: { filters: { tag: "phone" }, count: 1, removeTags: ["bills"] } });
    await call("tag_matching_transactions", { body: { filters: { tag: "phone" }, count: 2, addTags: ["Bills"] } }, true);
    expect(await call("rename_tag", { body: { tag: "PHONE", name: "Phone 2026" } })).toMatchObject({ tag: "Phone 2026", changedCount: 1 });
    expect(await call("list_tags")).toEqual({ tags: [{ name: "Phone 2026", count: 1 }] });
    expect(await call("search_transactions", { tag: "phone 2026" })).toMatchObject({ transactions: [{ id: payment.id, tags: ["Phone 2026"] }] });
    expect(await call("delete_tag", { tag: "Phone 2026" })).toMatchObject({ deleted: true, changedCount: 1 });
    // One change: a new category, its target and money, by names instead of IDs.
    const steps = [
      { tool: "create_category", as: "trip", args: { body: { groupId, name: "Trip" } } },
      { tool: "set_target", args: { categoryId: "$trip", body: { month, target: goal } } },
      { tool: "assign_budget", args: { body: { month, categoryId: "$trip", assignedCents: 5000 } } },
    ];
    const totals: any = await call("preview_changes", { body: { steps } });
    const change = { body: { requestId: crypto.randomUUID(), steps } };
    const made: any = await call("make_changes", change);
    expect(made).toMatchObject({ repeated: false, after: totals.after, rowCounts: { categories: 1, category_targets: 1, budgets: 1 } });
    expect(await call("make_changes", change)).toMatchObject({ id: made.id, repeated: true, rowCounts: { categories: 1, category_targets: 1, budgets: 1 } });
    await call("make_changes", { body: { ...change.body, steps: steps.slice(0, 1) } }, true);
    expect(await call("list_changes", { limit: 1 })).toMatchObject({ changes: [{ id: made.id, actor: "owner", operation: "make_changes" }] });
    await call("undo_change", { body: { id: made.id } });
    await call("undo_change", { body: { id: made.id } }, true);
    expect(JSON.stringify(await read("categories"))).not.toContain("Trip");
    await expect(client.callTool({ name: "make_changes", arguments: { body: { requestId: crypto.randomUUID(),
      steps: [steps[0], { tool: "assign_budget", args: { body: { month, categoryId: "gone", assignedCents: 1 } } }] } } }))
      .resolves.toMatchObject({ isError: true, structuredContent: { step: 2 } });
    expect(JSON.stringify(await read("categories"))).not.toContain("Trip");
    for (const t of tools) if (t.annotations?.readOnlyHint && remaining.has(t.name)) await call(t.name);

    await call("clear_target", { categoryId, month });
    await call("delete_bill", { id });
    await call("delete_transaction", { id: transfer });
    expect(await call("bulk_delete_transactions", { body: { transactionIds: [payment.id] } })).toMatchObject({ deletedCount: 1, removedIds: [payment.id] });
    await call("delete_category", { id: categoryId });
    await call("delete_category_group", { id: groupId });
    await call("delete_account", { id: card });
    await call("delete_account", { id: accountId });
    expect((await read("accounts")).accounts).toEqual([]);
    expect([...remaining]).toEqual([]);
  } finally {
    await client.close();
  }
});

test("optional AI tools return a draft and answer without writing", async () => {
  vi.mocked(chatJson).mockResolvedValueOnce({ amount_minor: 34000, payee: "Market", confidence: 0.9 });
  const askModel = new MockLanguageModelV4({ doStream: async () => ({
    stream: convertArrayToReadableStream([
      { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "No spending." }, { type: "text-end", id: "t" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" },
        usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } } },
    ]),
  }) });
  const app = createApp({ db: migratedTestDb(), config: testConfig({ requireAuth: true, ai: { enabled: true } }), askModel });
  const { client, auth } = await connect(app);
  try {
    const draft = await client.callTool({ name: "parse_expense", arguments: { body: { text: "Market 340" } } });
    expect(draft.structuredContent).toMatchObject({ amountCents: 34000 });
    const answer = await client.callTool({ name: "ask", arguments: { body: { messages: [{ role: "user", content: "How much?" }] } } });
    expect(answer.structuredContent).toMatchObject({ events: [{ type: "delta", text: "No spending." }, { type: "done" }] });
    expect((await send(app, "GET", "/api/v1/transactions/search", undefined, auth)).body.transactions).toEqual([]);
  } finally {
    await client.close();
  }
});

test("read-only MCP exposes a compact live snapshot, resources and prompts without write tools", async () => {
  const { app, db } = testApp({ requireAuth: true, ai: { enabled: true } });
  const { client, auth, owner } = await connect(app, "/read-only");
  try {
    const { tools } = await client.listTools();
    expect(tools.every(tool => tool.annotations?.readOnlyHint && !tool.annotations?.openWorldHint)).toBe(true);
    expect(tools.some(tool => tool.name === "create_account")).toBe(false);
    await expect(client.callTool({ name: "create_account", arguments: { body: { name: "Unwanted" } } })).rejects.toThrow("not found");
    const uri = "worthnook://budget/current";
    expect((await client.listResources()).resources.map(r => r.uri)).toContain(uri);
    expect((await client.getPrompt({ name: "review_budget" })).messages[0]?.role).toBe("user");
    const skill = await client.callTool({ name: "read_skill", arguments: { name: "plan_payday" } });
    expect(skill.content).toEqual([{ type: "text", text: expect.stringContaining("read-only") }]);
    const before = await client.callTool({ name: "budget_snapshot", arguments: {} });
    expect(before.structuredContent).toMatchObject({ accounts: [], readyToAssign: 0 });
    const card = { name: "Card", kind: "credit_card" };
    expect((await send(app, "POST", "/api/v1/accounts", card, owner)).status).toBe(201);
    const spec = (await send(app, "GET", "/api/v1/openapi.json")).body;
    for (const [path, methods] of Object.entries<object>(spec.paths)) {
      for (const method of Object.keys(methods)) {
        if (method === "get" || ["/api/v1/auth/logout", "/api/v1/budget/preview", "/api/v1/budget/compare", "/api/v1/changes/preview"].includes(path)) continue;
        const response = await app.request(path.replace(/\{\w+\}/g, "sample"), { method: method.toUpperCase(), headers: auth });
        expect(response.status, method + " " + path).toBe(403);
      }
    }
    expect((await send(app, "POST", "/api/v1/mcp", {}, auth)).status).toBe(403);
    expect((await send(app, "GET", "/api/v1/auth/me", undefined, auth)).status).toBe(403);
    expect((await send(app, "GET", "/api/v1/accounts", undefined, auth)).status).toBe(200);
    const changes = () => db.$client.query("SELECT total_changes() AS n").get();
    const start = changes();
    const preview = await client.callTool({ name: "preview_plan", arguments: {
      body: { month: z.object({ month: z.string() }).parse(before.structuredContent).month, scenario: { kind: "payday" } },
    } });
    expect(preview.structuredContent).toMatchObject({ canApply: false, changes: [] });
    const comparison = await client.callTool({ name: "compare_plans", arguments: {
      body: { month: planPreview.parse(preview.structuredContent).month, options: [
        { name: "One", scenario: { kind: "payday" } }, { name: "Two", scenario: { kind: "payday" } },
      ] },
    } });
    expect(comparisonResult.parse(comparison.structuredContent).options).toHaveLength(2);
    expect(tools.some(t => t.name === "apply_plan" || t.name === "reconcile_account")).toBe(false);
    const [snapshot] = (await client.readResource({ uri })).contents;
    expect(snapshot && "text" in snapshot && JSON.parse(snapshot.text)).toMatchObject({ accounts: [{ name: "Card" }] });
    expect(changes()).toEqual(start);
    expect((await send(app, "POST", "/api/v1/auth/logout", undefined, auth)).status).toBe(200);
    expect((await send(app, "GET", "/api/v1/accounts", undefined, auth)).status).toBe(401);
    expect((await send(app, "GET", "/api/v1/accounts", undefined, owner)).status).toBe(200);
  } finally {
    await client.close();
  }
});

test("calendar windows end at the requested day and budget navigation stays within four-digit years", async () => {
  const { app } = testApp();
  const last = await send(app, "GET", "/api/v1/reports/period?startDate=9999-12-30&endDate=9999-12-31");
  expect(last.body.days.map((day: { date: string }) => day.date)).toEqual(["9999-12-30", "9999-12-31"]);
  expect((await send(app, "GET", "/api/v1/budget/plan?month=9999-12")).status).toBe(400);
  expect((await send(app, "GET", "/api/v1/month?month=0001-01")).status).toBe(400);
});

test("stateful MCP subscriptions deliver committed changes, stop on unsubscribe and close with DELETE", async () => {
  const { app } = testApp({ requireAuth: true });
  const { client, transport, auth, owner } = await connect(app, "/read-only");
  const uri = "worthnook://accounts";
  const updated: string[] = [];
  const logs: unknown[] = [];
  const path = "/api/v1/mcp/read-only";
  const headers = { ...auth, "Mcp-Session-Id": transport.sessionId!, accept: "text/event-stream" };
  try {
    expect(transport.sessionId).toBeTruthy();
    expect(client.getServerCapabilities()?.resources?.subscribe).toBe(true);
    client.setNotificationHandler("notifications/resources/updated", event => { updated.push(event.params.uri); });
    client.setNotificationHandler("notifications/message", event => { logs.push(event.params.data); });
    await client.setLoggingLevel("info");
    await client.subscribeResource({ uri });
    const bad = await send(app, "POST", "/api/v1/accounts", { name: "Bad", statementDay: 1 }, owner);
    expect(bad.status).toBe(422);
    await send(app, "POST", "/api/v1/accounts", { name: "Bank" }, owner);
    await vi.waitFor(() => expect(updated).toEqual([uri]));
    expect(logs).toEqual(["Ledger updated."]);
    const { body: { accounts: [bank] } } = await send(app, "GET", "/api/v1/accounts", undefined, owner);
    await send(app, "POST", "/api/v1/transactions", { accountId: bank.id, amountCents: -100, date: "2026-09-01" }, owner);
    await vi.waitFor(() => expect(updated.splice(0)).toEqual([uri, uri]));
    await client.unsubscribeResource({ uri });
    await client.subscribeResource({ uri: "worthnook://bootstrap" });
    await send(app, "POST", "/api/v1/accounts", { name: "Cash" }, owner);
    await vi.waitFor(() => expect(updated).toEqual(["worthnook://bootstrap"]));
    await transport.terminateSession();
    expect((await app.request(path, { headers })).status).toBe(404);
  } finally { await client.close(); }
});

test("all skills and live resources are readable with the official client", async () => {
  const { app } = testApp({ requireAuth: true });
  const { client } = await connect(app);
  try {
    const names = ["bootstrap_household", "log_purchases", "review_budget", "plan_payday",
      "evaluate_purchase", "audit_subscriptions", "monthly_close"];
    expect((await client.listPrompts()).prompts.map(p => p.name).sort()).toEqual(names.toSorted());
    for (const name of names) {
      const prompt = await client.getPrompt({ name });
      const result = await client.readResource({ uri: "worthnook://skills/" + name });
      expect(client.getInstructions()).toContain(name);
      const tool = await client.callTool({ name: "read_skill", arguments: { name } });
      const { text } = z.object({ text: z.string() }).parse(prompt.messages[0]?.content);
      expect(result.contents[0]).toMatchObject({ mimeType: "text/markdown", text });
      expect(tool.content).toEqual([{ type: "text", text }]);
    }
    for (const path of ["bootstrap", "budget/current", "budget/plan", "bills/current", "accounts", "categories",
      "overview", "goals", "reports/review"]) {
      const result = await client.readResource({ uri: "worthnook://" + path });
      expect(result.contents[0]).toMatchObject({ mimeType: "application/json" });
    }
  } finally { await client.close(); }
});

test("a ninth MCP session replaces the least used of its own credential, and idle ones expire", async () => {
  const { app, db } = testApp({ requireAuth: true });
  const { body: { user } } = await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "local fixture password" });
  const { createSession } = await import("./auth/sessions.ts");
  const auth = { authorization: "Bearer " + createSession(db, user.id).token };
  const other = { authorization: "Bearer " + createSession(db, user.id).token };
  const url = "/api/v1/mcp";
  const init = (headers: typeof auth = auth) => app.request(url, {
    method: "POST", headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "session-test", version: "1" },
    } }),
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const open = async (headers = auth) => {
      const response = await init(headers);
      expect(response.status).toBe(200);
      await response.text();
      return response.headers.get("mcp-session-id")!;
    };
    const rpc = (id: string | null, method: string, params = {}) => app.request(url, {
      method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
      headers: { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25", ...id && { "mcp-session-id": id } },
    });
    const close = (id: string, headers = auth) => app.request(url, { method: "DELETE", headers: { ...headers, "mcp-session-id": id } });
    const isolated = await open(other);
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(await open());
    // The first is used again, so the second is now the one left alone the longest.
    const used = await rpc(ids[0]!, "ping");
    expect(used.status).toBe(200);
    await used.text();
    const ninth = await open();
    expect((await rpc(ids[1]!, "ping")).status).toBe(404);
    for (const id of [ids[0]!, ids[2]!, ninth]) {
      const response = await rpc(id, "ping");
      expect(response.status).toBe(200);
      await response.text();
    }
    // A single call needs no session.
    const single = await rpc(null, "tools/call", { name: "list_accounts", arguments: {} });
    expect(single.status).toBe(200);
    expect(await single.text()).toContain('"accounts"');
    expect((await close(isolated)).status).toBe(404);
    expect((await close(isolated, other)).status).toBe(200);
    vi.advanceTimersByTime(30 * 60_000);
    expect((await close(ninth)).status).toBe(404);
  } finally { vi.useRealTimers(); }
});

test("events stream without a login when the server runs without one", async () => {
  const response = await testApp().app.request("/api/v1/events");
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: ready\ndata: {}\n\n");
  await reader.cancel();
});

test("events report only committed operations and stop when the credential loses access", async () => {
  const { app } = testApp({ requireAuth: true });
  const path = "/api/v1/events";
  expect((await app.request(path)).status).toBe(401);
  const setup = await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "local fixture password" });
  const owner = { cookie: setup.headers.get("set-cookie")! };
  const { body } = await send(app, "POST", "/api/v1/tokens", { name: "Review", scope: "read-only" }, owner);
  const response = await app.request(path, { headers: { authorization: "Bearer " + body.token, "accept-encoding": "gzip" } });
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const reader = response.body!.getReader();
  const frame = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await frame()).toBe("event: ready\ndata: {}\n\n");
  const bad = await send(app, "POST", "/api/v1/accounts", { name: "Bad", statementDay: 1 }, owner);
  expect(bad.status).toBe(422);
  const plan = { id: crypto.randomUUID(), accounts: [{ key: "bank", name: "Bank", openingBalanceCents: 500 }] };
  for (let i = 0; i < 2; i++) expect((await send(app, "POST", "/api/v1/bootstrap/apply", plan, owner)).status).toBe(200);
  expect(await frame()).toBe('event: ledger\ndata: {"operation":"bootstrap_ledger"}\n\n');
  expect((await send(app, "PATCH", "/api/v1/tokens/" + body.id, { paused: true }, owner)).status).toBe(200);
  await send(app, "POST", "/api/v1/accounts", { name: "Cash" }, owner);
  expect((await reader.read()).done).toBe(true);
  vi.useFakeTimers();
  try {
    const session = await app.request(path, { headers: owner });
    const events = session.body!.getReader();
    expect((await events.read()).done).toBe(false);
    await send(app, "POST", "/api/v1/auth/logout", undefined, owner);
    vi.advanceTimersByTime(30_000);
    expect((await events.read()).done).toBe(true);
  } finally { vi.useRealTimers(); }
});

test("disconnecting frees an event stream slot", async () => {
  const { app } = testApp({ requireAuth: true });
  const setup = await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "local fixture password" });
  const headers = { cookie: setup.headers.get("set-cookie")! };
  const open = () => app.request("/api/v1/events", { headers });
  const streams = await Promise.all(Array.from({ length: 8 }, open));
  expect((await open()).status).toBe(503);
  await streams.pop()!.body!.cancel();
  const replacement = await open();
  expect(replacement.status).toBe(200);
  await Promise.all([...streams, replacement].map(response => response.body!.cancel()));
});
