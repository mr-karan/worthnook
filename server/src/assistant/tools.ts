import { jsonSchema, tool, type JSONSchema7, type ToolSet } from "ai";
import { z } from "zod";

import { uuidv5, WORTHNOOK_ID_NAMESPACE } from "../canonical_ids.ts";
import type { Request } from "../mcp/api.ts";
import { tools as catalog, type Tool } from "../mcp/catalog.ts";
import { runTool } from "../mcp/protocol.ts";
import { monthField, ymdField } from "../routes/_fields.ts";

/** Runs the built-in MCP catalog's tools, so validation, the untrustedData envelope, `origin: "mcp"` and `force` removal are the adapter's code. Statement and reconcile tools stay out: those are a person's call in the web client. */
export const READ_TOOLS = [
  "get_context", "search_transactions", "get_transaction", "get_overview",
  "get_budget_plan", "get_standing", "get_net_position",
  "get_spending_report", "get_spending_trends", "get_income_expense", "list_upcoming_bills", "list_payees",
] as const;

export const WRITE_TOOLS = [
  "record_transaction", "create_transfer", "correct_transaction",
  "set_transaction_category", "set_transaction_tags", "assign_budget", "move_budget",
] as const;

/** Creates whose id the server mints from the chat, tool call and arguments: a replayed approval reuses it so the retry key returns the stored row. Arguments are in the key because some providers number calls per turn. */
const MINTED_ID = new Set(["record_transaction", "create_transfer"]);

const pageField = z.enum(["overview", "activity", "plan", "accounts", "insights", "rules", "settings"]);
const idField = z.string().min(1).max(128);
const clientOutput = z.strictObject({ done: z.string().max(500) });

/** Browser-run tools: they write nothing, so no `execute` here; the panel returns `done`. */
export const CLIENT_TOOLS = {
  navigate: tool({
    description: "Open a page of the web app. Writes nothing.",
    inputSchema: z.strictObject({ page: pageField }),
    outputSchema: clientOutput,
  }),
  filter_activity: tool({
    description: "Open Activity with filters applied. Every field is optional; ids come from get_context. range is a preset; use range custom with start and end for exact dates. flow spend shows spending, in shows money in, out shows money out. Writes nothing.",
    inputSchema: z.strictObject({
      query: z.string().max(200).optional(),
      range: z.enum(["month", "last-month", "3m", "year", "all", "custom"]).optional(),
      start: ymdField.optional(),
      end: ymdField.optional(),
      accountId: idField.optional(),
      categoryId: idField.optional(),
      payee: z.string().max(200).optional(),
      flow: z.enum(["all", "spend", "in", "out"]).optional(),
      uncategorised: z.boolean().optional(),
    }),
    outputSchema: clientOutput,
  }),
  open_plan_category: tool({
    description: "Open Plan at a month with one category's envelope open. categoryId comes from get_context or get_budget_plan. Writes nothing.",
    inputSchema: z.strictObject({ categoryId: idField, month: monthField.optional() }),
    outputSchema: clientOutput,
  }),
  open_log_expense: tool({
    description: "Open Log expense with a one-line entry filled in, such as \"450 swiggy yesterday\". The person checks the draft and saves it. Writes nothing by itself.",
    inputSchema: z.strictObject({ text: z.string().min(1).max(500) }),
    outputSchema: clientOutput,
  }),
  open_import: tool({
    description: "Open the statement import page, where the person uploads a bank or card statement. Writes nothing.",
    inputSchema: z.strictObject({}),
    outputSchema: clientOutput,
  }),
};

function catalogTool(name: string): Tool {
  const found = catalog.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`The MCP catalog has no ${name} tool.`);
  return found;
}

function modelSchema(item: Tool): JSONSchema7 {
  const schema = item.inputSchema;
  if (!MINTED_ID.has(item.name)) return schema as JSONSchema7;
  const { id: _id, ...properties } = schema.properties ?? {};
  return { ...schema, properties, required: (schema.required ?? []).filter((key) => key !== "id") } as JSONSchema7;
}

function serverTool(item: Tool, request: Request, chatId: string) {
  return tool({
    description: item.description,
    // Validation is runTool's, so a refusal is the same invalid_request envelope as the MCP's.
    inputSchema: jsonSchema<Record<string, unknown>>(modelSchema(item)),
    execute: async (input, { toolCallId }) => {
      const args = MINTED_ID.has(item.name)
        ? { ...input, id: uuidv5(WORTHNOOK_ID_NAMESPACE, `assistant:${chatId}:${toolCallId}:${JSON.stringify(input)}`) }
        : input;
      return (await runTool(item, args, request)).body;
    },
  });
}

export function assistantTools(request: Request, chatId: string) {
  const server: ToolSet = {};
  for (const name of [...READ_TOOLS, ...WRITE_TOOLS]) server[name] = serverTool(catalogTool(name), request, chatId);
  return { ...server, ...CLIENT_TOOLS };
}

export const TOOL_APPROVAL = Object.fromEntries(WRITE_TOOLS.map((name) => [name, "user-approval" as const]));
