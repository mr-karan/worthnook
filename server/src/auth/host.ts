import { loadConfig } from "../config.ts";
import { getDb, type Db } from "../db/index.ts";
import { loadOrCreateSessionSecret } from "./secret.ts";
import { createWebAuth, type WebAuth } from "./sessions.ts";

export function openHost(): { db: Db; web: WebAuth } {
  const config = loadConfig();
  const db = getDb(config.dbPath);
  const web = createWebAuth({ db, policy: config.webSession, secret: loadOrCreateSessionSecret(config.dataDir) });
  return { db, web };
}
