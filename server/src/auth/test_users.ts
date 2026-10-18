import type { WebSessionPolicy } from "../config.ts";
import type { Db } from "../db/index.ts";
import { authUsers } from "../db/schema.ts";
import { createKey } from "./keys.ts";
import type { Scope } from "./scopes.ts";
import { createWebAuth, type WebAuth } from "./sessions.ts";


const TEST_USERS = [
  { id: "p1", name: "Person 1" },
  { id: "p2", name: "Person 2" },
] as const;

export function insertUsers(
  db: Db,
  users: ReadonlyArray<{ id: string; name: string; username?: string }> = TEST_USERS,
): void {
  const at = new Date();
  for (const [index, user] of users.entries()) {
    db.insert(authUsers).values({
      id: user.id,
      name: user.name,
      email: `${user.id}@users.worthnook.invalid`,
      username: user.username ?? user.id.toLowerCase(),
      // Distinct creation times keep listUsers in insertion order.
      createdAt: new Date(at.getTime() + index),
      updatedAt: at,
    }).run();
  }
}

const NO_BROWSER: WebSessionPolicy = { trustedOrigins: [], secureCookies: false };
export const TEST_SECRET = "test-session-secret-0123456789abcdef";

export function testWebAuth(db: Db, policy: WebSessionPolicy = NO_BROWSER): WebAuth {
  return createWebAuth({ db, policy, secret: TEST_SECRET });
}

export async function issueKey(web: WebAuth, userId: string, scopes: Scope[]): Promise<string> {
  return (await createKey(web, userId, { name: "test", scopes })).secret;
}
