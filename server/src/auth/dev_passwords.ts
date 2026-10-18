import { existsSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

import type { Db } from "../db/index.ts";
import type { WebAuth } from "./sessions.ts";
import { createFixtureUser, createLogin, findUserByUsername, renameUser, setUserPassword, type User } from "./users.ts";

/** Fixtures for generated data, like the dev API key, not secrets. */
const DEV_USERS = [
  { username: "dev", name: "Dev" },
  { username: "dev2", name: "Dev 2" },
] as const;
export const DEV_PASSWORD = "devpassword";
export const DEV_LOGIN_LINE = `Log in as ${DEV_USERS.map((user) => user.username).join(" or ")}, password ${DEV_PASSWORD}`;

export type FixtureCredentials =
  | { kind: "passwordless" }
  | { kind: "dev_password"; devDir: string };

async function ensureDevUser(auth: WebAuth, db: Db, dev: (typeof DEV_USERS)[number], credentials: FixtureCredentials): Promise<User> {
  const existing = findUserByUsername(db, dev.username);
  if (!existing) {
    if (credentials.kind === "passwordless") return createFixtureUser(auth, dev);
    const result = await createLogin(db, { ...dev, password: DEV_PASSWORD }, { role: "admin", precondition: "any_install" });
    if (result.kind !== "created") throw new Error(`The dev user ${dev.username} was not created: ${result.kind}`);
    return result.user;
  }
  if (existing.name !== dev.name) await renameUser(auth, existing.id, { name: dev.name });
  if (credentials.kind === "dev_password") await setUserPassword(auth, db, existing.id, DEV_PASSWORD);
  return { ...existing, name: dev.name };
}

export async function ensureDevUsers(auth: WebAuth, db: Db, credentials: FixtureCredentials): Promise<[User, User]> {
  const filename = db.$client.filename;
  if (credentials.kind === "dev_password" && filename !== ":memory:" && !isThrowawayDatabase(filename, credentials.devDir)) {
    throw new Error(`Refusing the dev password: ${filename} is not a throwaway ledger.`);
  }
  const [first, second] = DEV_USERS;
  return [await ensureDevUser(auth, db, first, credentials), await ensureDevUser(auth, db, second, credentials)];
}

function realDir(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

/**
 * Seeding a known password is allowed only under the dev ledger or temp directory. A symlinked
 * database path is refused (SQLite would follow it); an existing file is judged by its real path.
 */
export function isThrowawayDatabase(dbPath: string, devDir: string): boolean {
  const path = resolve(dbPath);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) return false;
  const file = stat ? realpathSync(path) : join(realDir(dirname(path)), basename(path));
  return [realDir(devDir), realDir(tmpdir())].some((root) => file.startsWith(`${root}${sep}`));
}
