import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { createApp } from "../../../../src/app.ts";
import { createWebAuth } from "../../../../src/auth/sessions.ts";
import { createLogin } from "../../../../src/auth/users.ts";
import { loadConfig } from "../../../../src/config.ts";
import { memoryDatabase } from "../../../../src/db/test_database.ts";
import * as schema from "../../../../src/db/schema.ts";

const sqlite = memoryDatabase();
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: "./drizzle" });
let app;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) });
const origin = `http://127.0.0.1:${server.port}`;
const config = {
  ...loadConfig(), requireAuth: true, ai: { enabled: false },
  webSession: { trustedOrigins: [origin], secureCookies: false },
};
const web = createWebAuth({ db, policy: config.webSession, secret: "demo-test-secret-0123456789abcdef" });
const created = await createLogin(db, { username: "visitor", name: "Demo visitor", password: "public-fixture-password" }, { role: "admin", precondition: "any_install" });
if (created.kind !== "created") throw new Error(`fixture login refused: ${created.kind}`);
const user = created.user;
app = createApp({ db, config, web });
console.log(`READY ${origin}`);
process.on("SIGTERM", () => { server.stop(true); sqlite.close(); process.exit(0); });
