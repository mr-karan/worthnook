// Prints each OpenAPI route as "METHOD /path", one per line, for the docs endpoint check.
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import * as schema from "../src/db/schema.ts";
import { memoryDatabase } from "../src/db/test_database.ts";

const db = drizzle(memoryDatabase(), { schema });
migrate(db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
const app = createApp({ db, config: { ...loadConfig(), requireAuth: false } });
const doc = await (await app.request("/api/v1/openapi.json")).json() as { paths: Record<string, Record<string, unknown>> };
const routes = Object.entries(doc.paths).flatMap(([path, ops]) => Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`));
process.stdout.write(`${routes.sort().join("\n")}\n`);
