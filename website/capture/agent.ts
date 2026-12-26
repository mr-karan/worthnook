import { issueToken } from "../../server/src/auth/tokens.ts";
import type { Db } from "../../server/src/db/index.ts";
import { accounts, categories } from "../../server/src/db/schema.ts";
import { householdToday } from "../../server/src/ledger/settings.ts";

export async function logPurchase(db: Db, url: URL) {
  const { token } = issueToken(db, { name: "Site recording", scope: "full" });
  const account = db.select().from(accounts).all().find(a => a.name === "HDFC Savings")!;
  const category = db.select().from(categories).all().find(c => c.name === "Eating out")!;
  const request = {
    name: "create_transaction",
    arguments: { body: {
      id: "331eee27-6848-476a-b0d6-45e9c4c09493",
      accountId: account.id, categoryId: category.id, date: householdToday(db),
      payeeName: "Swiggy", amountCents: -34000,
    } },
  };
  const { Client, StreamableHTTPClientTransport } = await import(Bun.resolveSync("@modelcontextprotocol/client", process.cwd()));
  const client = new Client({ name: "site-capture", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: "Bearer " + token } },
    }));
    const result = await client.callTool(request);
    if (result.isError || result.content[0]?.type !== "text") throw new Error("MCP purchase failed");
    const transcript = { request: JSON.stringify(request), reply: result.content[0].text };
    await Bun.write(import.meta.dir + "/agent-transcript.json", JSON.stringify(transcript, null, 2) + "\n");
  } finally {
    await client.close();
  }
}
