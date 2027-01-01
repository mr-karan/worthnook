import { issueToken } from "../../server/src/auth/tokens.ts";
import type { Db } from "../../server/src/db/index.ts";
import { accounts, categories } from "../../server/src/db/schema.ts";
import { householdToday } from "../../server/src/ledger/settings.ts";

type Call = { name: string; arguments: Record<string, unknown> };

/** Connects the official client with a full token of its own, as an owner's agent would. */
async function connect(db: Db, url: URL, name: string) {
  const { token } = issueToken(db, { name, scope: "full" });
  const { Client, StreamableHTTPClientTransport } = await import(Bun.resolveSync("@modelcontextprotocol/client", process.cwd()));
  const client = new Client({ name: "site-capture", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: "Bearer " + token } },
  }));
  return {
    async call(request: Call): Promise<string> {
      const result = await client.callTool(request);
      if (result.isError || result.content[0]?.type !== "text") throw new Error("MCP " + request.name + " failed");
      return result.content[0].text;
    },
    close: () => client.close() as Promise<void>,
  };
}

const named = (rows: { id: string; name: string }[], name: string) => rows.find(row => row.name === name)!.id;

export async function logPurchase(db: Db, url: URL) {
  const request = {
    name: "create_transaction",
    arguments: { body: {
      id: "331eee27-6848-476a-b0d6-45e9c4c09493",
      accountId: named(db.select().from(accounts).all(), "HDFC Savings"),
      categoryId: named(db.select().from(categories).all(), "Eating out"), date: householdToday(db),
      payeeName: "Swiggy", amountCents: -34000,
    } },
  };
  const agent = await connect(db, url, "Site recording");
  try {
    const transcript = { request: JSON.stringify(request), reply: await agent.call(request) };
    await Bun.write(import.meta.dir + "/agent-transcript.json", JSON.stringify(transcript, null, 2) + "\n");
  } finally {
    await agent.close();
  }
}

/**
 * The agent in the launch film, named Claude in History. launch.js enters the trip it works on.
 * Every request and reply is kept in [file], and the film's maker checks the words it shows against them.
 */
export async function tripAgent(db: Db, url: URL, file: string) {
  const agent = await connect(db, url, "Claude");
  const said: (Call & { reply: unknown })[] = [];
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = JSON.parse(await agent.call({ name, arguments: args }));
    said.push({ name, arguments: args, reply });
    await Bun.write(file, JSON.stringify(said, null, 2) + "\n");
    return reply;
  };
  const trip = { startDate: "2026-12-11", endDate: "2026-12-12" };
  return {
    // This ID sorts after the ones launch.js gives the owner's entries, so the agent's lands on top of its day.
    log: () => call("create_transaction", { body: {
      id: "7a2b6c1e-0000-4000-8000-000000000009",
      accountId: named(db.select().from(accounts).all(), "Cash"),
      categoryId: named(db.select().from(categories).all(), "Eating out"), date: trip.endDate,
      payeeName: "Baga Beach Shack", amountCents: -215000, tags: ["goa"],
    } }),
    // The tool refuses unless the count matches what the search found, so the agent looks first.
    async tag() {
      const found = await call("search_transactions", { ...trip, totals: "register", limit: "1" });
      await call("tag_matching_transactions", { body: { filters: trip, count: found.totals.entryCount, addTags: ["goa"] } });
    },
    total: () => call("search_transactions", { tag: "goa", totals: "spending", limit: "1" }),
    report: () => call("create_saved_report", { body: { name: "Goa trip", filters: { tag: ["goa"] } } }),
    close: agent.close,
  };
}
