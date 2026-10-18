import { randomUUID } from "node:crypto";

import { generateRandomString } from "better-auth/crypto";
import { and, asc, eq, isNotNull } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { authAccounts, authUsers } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { endOAuthConnections } from "./oauth.ts";
import { CREDENTIAL_PROVIDER, hashPassword, passwordProblem } from "./passwords.ts";
import type { WebAuth } from "./sessions.ts";
import { normalizeUsername, usernameProblem } from "./usernames.ts";

// Users live only in better-auth's user table; createLogin writes user and password in one transaction because the adapter cannot.

export interface User {
  id: string;
  name: string;
  username: string;
}

const userColumns = { id: authUsers.id, name: authUsers.name, username: authUsers.username };

export function listUsers(db: Db): User[] {
  return db.select(userColumns).from(authUsers).orderBy(asc(authUsers.createdAt), asc(authUsers.id)).all();
}

export function findUser(db: Db, id: string): User | undefined {
  return db.select(userColumns).from(authUsers).where(eq(authUsers.id, id)).get();
}

export function findUserByUsername(db: Db, username: string): User | undefined {
  return db.select(userColumns).from(authUsers).where(eq(authUsers.username, normalizeUsername(username))).get();
}

export function isUser(db: Db, id: string): boolean {
  return findUser(db, id) !== undefined;
}

export type UserRole = typeof authUsers.$inferSelect.role;

export function findIdentityRole(db: Db, id: string): UserRole | undefined {
  return db.select({ role: authUsers.role }).from(authUsers).where(eq(authUsers.id, id)).get()?.role;
}

export function isInstallClaimed(db: DbOrTx): boolean {
  return db.select({ id: authUsers.id }).from(authUsers).limit(1).get() !== undefined;
}

export interface UserLogin extends User {
  role: UserRole;
  canLogIn: boolean;
}

export function listUserLogins(db: Db): UserLogin[] {
  return db.select({ ...userColumns, role: authUsers.role, password: authAccounts.password })
    .from(authUsers)
    .leftJoin(authAccounts, and(
      eq(authAccounts.userId, authUsers.id),
      eq(authAccounts.providerId, CREDENTIAL_PROVIDER),
      isNotNull(authAccounts.password),
    ))
    .orderBy(asc(authUsers.createdAt), asc(authUsers.id))
    .all()
    .map(({ password, ...user }) => ({ ...user, canLogIn: password !== null }));
}

const OPERATOR = { method: "admin" } as const;

/** better-auth requires a unique email on every user; nobody signs in or gets mail with this one. */
function placeholderEmail(): string {
  return `${randomUUID()}@users.worthnook.invalid`;
}

export async function assertUsernameAvailable(auth: WebAuth, username: string): Promise<void> {
  const { available } = await auth.api.isUsernameAvailable({ body: { username } });
  if (!available) throw new Error(`Another user already has the username "${normalizeUsername(username)}".`);
}

export interface LoginDraft {
  username: string;
  name: string;
  password: string;
}

export type LoginPrecondition = "install_unclaimed" | "any_install";

export type CreateLoginResult =
  | { kind: "created"; user: User }
  | { kind: "invalid"; field: keyof LoginDraft; problem: string }
  | { kind: "username_taken"; username: string }
  | { kind: "install_claimed" };

type LoginRefusal = Exclude<CreateLoginResult, { kind: "created" | "invalid" }>;

function parseLoginDraft(draft: LoginDraft): LoginDraft | Extract<CreateLoginResult, { kind: "invalid" }> {
  const name = draft.name.trim();
  const usernameIssue = usernameProblem(draft.username);
  if (usernameIssue !== undefined) return { kind: "invalid", field: "username", problem: usernameIssue };
  if (name === "") return { kind: "invalid", field: "name", problem: "A name needs at least one character." };
  const passwordIssue = passwordProblem(draft.password);
  if (passwordIssue !== undefined) return { kind: "invalid", field: "password", problem: passwordIssue };
  return { username: normalizeUsername(draft.username), name, password: draft.password };
}

function loginRefusal(db: DbOrTx, username: string, precondition: LoginPrecondition): LoginRefusal | undefined {
  if (precondition === "install_unclaimed" && isInstallClaimed(db)) {
    return { kind: "install_claimed" };
  }
  if (db.select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.username, username)).get() !== undefined) {
    return { kind: "username_taken", username };
  }
  return undefined;
}

function libraryId(): string {
  return generateRandomString(32, "a-z", "A-Z", "0-9");
}

/** One IMMEDIATE transaction so a crash leaves neither row; the argon2 hash is computed first because the transaction cannot await. */
export async function createLogin(
  db: Db,
  draft: LoginDraft,
  options: { role: UserRole; precondition: LoginPrecondition },
): Promise<CreateLoginResult> {
  const parsed = parseLoginDraft(draft);
  if ("kind" in parsed) return parsed;
  const early = loginRefusal(db, parsed.username, options.precondition);
  if (early !== undefined) return early;
  const hash = await hashPassword(parsed.password);
  return db.transaction((tx): CreateLoginResult => {
    const refused = loginRefusal(tx, parsed.username, options.precondition);
    if (refused !== undefined) return refused;
    const id = libraryId();
    const at = new Date();
    tx.insert(authUsers).values({
      id,
      name: parsed.name,
      email: placeholderEmail(),
      emailVerified: false,
      username: parsed.username,
      role: options.role,
      createdAt: at,
      updatedAt: at,
    }).run();
    tx.insert(authAccounts).values({
      id: libraryId(),
      accountId: id,
      providerId: CREDENTIAL_PROVIDER,
      userId: id,
      password: hash,
      createdAt: at,
      updatedAt: at,
    }).run();
    return { kind: "created", user: { id, name: parsed.name, username: parsed.username } };
  }, { behavior: "immediate" });
}

export async function createFixtureUser(auth: WebAuth, fixture: { username: string; name: string }): Promise<User> {
  const context = await auth.$context;
  const created = await context.internalAdapter.createUser({
    name: fixture.name,
    email: placeholderEmail(),
    emailVerified: false,
    username: fixture.username,
  }, OPERATOR);
  return { id: created.id, name: created.name, username: normalizeUsername(fixture.username) };
}

/** Sessions and keys survive a rename: they belong to the user id. */
export async function renameUser(auth: WebAuth, id: string, change: { username?: string; name?: string }): Promise<void> {
  const context = await auth.$context;
  await context.internalAdapter.updateUser(id, change);
}

export async function setUserPassword(auth: WebAuth, db: Db, id: string, password: string): Promise<void> {
  const context = await auth.$context;
  const hash = await context.password.hash(password);
  if (await context.internalAdapter.findCredentialAccount(id)) {
    await context.internalAdapter.updatePassword(id, hash);
  } else {
    await context.internalAdapter.linkAccount({ accountId: id, providerId: CREDENTIAL_PROVIDER, userId: id, password: hash });
  }
  await context.internalAdapter.deleteUserSessions(id);
  endOAuthConnections(db, id);
}
