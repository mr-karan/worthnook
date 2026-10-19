// The assistant's browser tools. Each changes what the person sees and writes
// nothing; the line it returns is what the tool card and the model are told.

import { MONEY_FLOW_LABELS, MONEY_FLOW_ORDER, RANGE_OPTIONS } from "@/pages/transactions/filters";
import { PAGE_PATHS, type Lookup } from "./toolText";

export interface ClientToolDeps {
  navigate: (to: string) => void;
  openLogExpense: (line: string) => void;
  lookup: Lookup;
}

export const CLIENT_TOOLS = new Set(["navigate", "filter_activity", "open_plan_category", "open_log_expense", "open_import"]);

type Args = Record<string, unknown>;

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function activityUrl(args: Args): { url: string; described: string[] } {
  const params = new URLSearchParams();
  const described: string[] = [];
  const set = (key: string, value: string | undefined, label?: string) => {
    if (value === undefined) return;
    params.set(key, value);
    if (label) described.push(label);
  };
  set("q", str(args.query), str(args.query) && `matching "${str(args.query)}"`);
  const range = str(args.range);
  set("range", range, range && (RANGE_OPTIONS.find((option) => option.key === range)?.label.toLowerCase() ?? range));
  set("start", str(args.start), str(args.start) && `from ${str(args.start)}`);
  set("end", str(args.end), str(args.end) && `to ${str(args.end)}`);
  set("accounts", str(args.accountId), "one account");
  set("category", str(args.categoryId), "one category");
  set("payee", str(args.payee), str(args.payee) && `payee ${str(args.payee)}`);
  const flow = str(args.flow);
  const knownFlow = MONEY_FLOW_ORDER.find((option) => option === flow);
  if (flow && flow !== "all") set("flow", flow, knownFlow ? MONEY_FLOW_LABELS[knownFlow].toLowerCase() : flow);
  if (args.uncategorised === true) set("uncat", "1", "uncategorised");
  const query = params.toString();
  return { url: `/transactions${query ? `?${query}` : ""}`, described };
}

/** Run one browser tool. Throws for arguments the page cannot use. */
export function runClientTool(name: string, args: Args, deps: ClientToolDeps): string {
  switch (name) {
    case "navigate": {
      const page = PAGE_PATHS[String(args.page)];
      if (!page) throw new Error("That page does not exist.");
      deps.navigate(page.path);
      return `Opened ${page.label}.`;
    }
    case "filter_activity": {
      const { url, described } = activityUrl(args);
      deps.navigate(url);
      return described.length > 0 ? `Opened Activity: ${described.join(", ")}.` : "Opened Activity.";
    }
    case "open_plan_category": {
      const categoryId = str(args.categoryId);
      const name = deps.lookup.category(categoryId);
      if (!categoryId || !name) throw new Error("That category does not exist.");
      const params = new URLSearchParams({ category: categoryId });
      const month = str(args.month);
      if (month) params.set("month", month);
      deps.navigate(`/budget?${params.toString()}`);
      return `Opened ${name} in Plan${month ? ` for ${month}` : ""}.`;
    }
    case "open_log_expense": {
      const line = str(args.text);
      if (!line) throw new Error("There is no transaction to fill in.");
      deps.openLogExpense(line);
      return "Opened Log expense with the transaction filled in. Nothing is saved until the person saves it.";
    }
    case "open_import":
      deps.navigate("/import");
      return "Opened Upload statement.";
    default:
      throw new Error(`Unknown browser tool ${name}.`);
  }
}
