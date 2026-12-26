import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { z } from "zod";

import { issueToken } from "../src/auth/tokens.ts";
import { loadConfig } from "../src/config.ts";
import { getDb } from "../src/db/index.ts";
import { users } from "../src/db/schema.ts";
import { nameField } from "../src/routes/_fields.ts";

const [command, ...args] = process.argv.slice(2);
try {
  const { values } = parseArgs({ args, options: { name: { type: "string" }, scope: { type: "string" } } });
  const input = z.strictObject({ name: nameField, scope: z.enum(["full", "read-only"]) }).safeParse(values);
  if (command !== "create" || !input.success) {
    throw new Error('Usage: bun scripts/tokens.ts create --name "Agent" --scope full|read-only');
  }
  const db = getDb(loadConfig().dbPath);
  migrate(db, { migrationsFolder: "./drizzle" });
  if (!db.select({ id: users.id }).from(users).where(eq(users.role, "owner")).get()) {
    throw new Error("No owner yet. Open /app/ in a browser and finish setup first.");
  }
  const { token, metadata } = issueToken(db, input.data);
  console.error(`Created ${metadata.scope} token for ${metadata.name}. Manage it in Settings → Agents.`);
  console.log(token);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
