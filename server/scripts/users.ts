import { z } from "zod";

import { openHost } from "../src/auth/host.ts";
import { createKey, keyCount, keyOwner, listKeys, revokeKey } from "../src/auth/keys.ts";
import { currentPasswordHash, passwordProblem } from "../src/auth/passwords.ts";
import type { WebAuth } from "../src/auth/sessions.ts";
import {
  pipedPassword,
  readHiddenLine,
  USER_KEY_USAGE,
  userAddArgs,
  userKeyArgs,
  userKeyRevokeArgs,
  userKeysArgs,
  userListArgs,
  userPasswdArgs,
  userRenameArgs,
  type PasswordSource,
} from "../src/auth/user_commands.ts";
import { normalizeUsername } from "../src/auth/usernames.ts";
import {
  assertUsernameAvailable,
  createLogin,
  findUser,
  findUserByUsername,
  listUsers,
  renameUser,
  setUserPassword,
  type User,
} from "../src/auth/users.ts";
import type { Db } from "../src/db/index.ts";
import { createKeySchema } from "../src/routes/keys.ts";

// Usage: bun run user:<command> -- <flags>. Passwords come from an echo-off prompt
// or --password-stdin, never argv or env. stdout carries only data a caller captures.

const PIPE_REFUSED = "Refusing to read a password from a pipe or a file without --password-stdin. Run this in a terminal and type the password when asked, or add --password-stdin and send the password as one line on stdin.";

async function readTypedPassword(label: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error(PIPE_REFUSED);
  const password = await readHiddenLine(`New password for ${label}: `, process.stdin, process.stderr);
  const problem = passwordProblem(password);
  if (problem) throw new Error(`${problem} Nothing was changed.`);
  if (await readHiddenLine("Type it again: ", process.stdin, process.stderr) !== password) {
    throw new Error("The two entries differ. Nothing was changed.");
  }
  return password;
}

async function readPipedPassword(): Promise<string> {
  // A terminal would echo what is typed, and the prompt already covers it.
  if (process.stdin.isTTY) throw new Error("--password-stdin reads a pipe. In a terminal, leave out the flag and type the password when asked.");
  const password = pipedPassword(await Bun.stdin.text());
  if (password === undefined) throw new Error("Send one line on stdin: the password, then at most one newline. Nothing was changed.");
  const problem = passwordProblem(password);
  if (problem) throw new Error(`${problem} Nothing was changed.`);
  return password;
}

function readNewPassword(label: string, source: PasswordSource): Promise<string> {
  return source === "stdin" ? readPipedPassword() : readTypedPassword(label);
}

function describe(user: User): string {
  return `${user.username} (${user.name})`;
}

function selectUser(db: Db, username: string): User {
  const user = findUserByUsername(db, username);
  if (!user) throw new Error(`No user has the username "${username}". See bun run user:list.`);
  return user;
}

function printTable<Column extends string>(columns: readonly Column[], rows: ReadonlyArray<Record<Column, string>>): void {
  const widths = columns.map((column) => Math.max(column.length, ...rows.map((row) => row[column].length)));
  const line = (cells: readonly string[]) => cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd();
  console.log(line(columns));
  for (const row of rows) console.log(line(columns.map((column) => row[column])));
}

function day(ms: number | null): string {
  return ms === null ? "never" : new Date(ms).toISOString().slice(0, 10);
}

async function add(web: WebAuth, db: Db, argv: string[]): Promise<void> {
  const { username, name, source } = userAddArgs(argv);
  // Check the name before the password, so a refused one costs no typing.
  await assertUsernameAvailable(web, username);
  const password = await readNewPassword(`${username} (${name})`, source);
  const result = await createLogin(db, { username, name, password }, { role: "admin", precondition: "any_install" });
  switch (result.kind) {
    case "created": return console.error(`Added ${describe(result.user)}.`);
    case "invalid": throw new Error(`${result.problem} Nothing was changed.`);
    case "username_taken": throw new Error(`Another user already has the username "${result.username}". Nothing was changed.`);
    case "install_claimed": throw new Error("This install already has a user. Nothing was changed.");
  }
}

async function passwd(web: WebAuth, db: Db, argv: string[]): Promise<void> {
  const { username, source } = userPasswdArgs(argv);
  const user = selectUser(db, username);
  const password = await readNewPassword(describe(user), source);
  await setUserPassword(web, db, user.id, password);
  console.error(`Password set for ${describe(user)}. Ended every browser session and OAuth connection of this user.`);
}

async function rename(web: WebAuth, db: Db, argv: string[]): Promise<void> {
  const { username, to, name } = userRenameArgs(argv);
  const user = selectUser(db, username);
  await renameUser(web, user.id, { ...(to === undefined ? {} : { username: to }), ...(name === undefined ? {} : { name }) });
  const renamed = { ...user, username: to === undefined ? user.username : normalizeUsername(to), name: name ?? user.name };
  console.error(`Renamed ${describe(user)} to ${describe(renamed)}.`);
}

function loginStatus(hasPassword: boolean): string {
  return hasPassword ? "ok" : "login blocked: no password";
}

function list(db: Db, argv: string[]): void {
  userListArgs(argv);
  printTable(["username", "name", "keys", "status", "id"], listUsers(db).map((user) => ({
    username: user.username,
    name: user.name,
    keys: String(keyCount(db, user.id)),
    status: loginStatus(currentPasswordHash(db, user.id) !== undefined),
    id: user.id,
  })));
}

async function key(web: WebAuth, db: Db, argv: string[]): Promise<void> {
  const { username, ...fields } = userKeyArgs(argv);
  const user = selectUser(db, username);
  // Same schema and createKey as the HTTP route, so CLI keys match Settings keys.
  const parsed = createKeySchema.safeParse(fields);
  if (!parsed.success) throw new Error(`${z.prettifyError(parsed.error)}\n${USER_KEY_USAGE}`);
  const { key: created, secret } = await createKey(web, user.id, parsed.data);
  const expiry = created.expiresAt === null ? "no expiry" : `expires ${day(created.expiresAt)}`;
  console.error(`Created API key ${created.id} "${created.name}" for ${describe(user)}: scopes ${created.scopes.join(",")}, ${expiry}. It acts as this user. The key is printed once, on stdout. Store it now.`);
  process.stdout.write(`${secret}\n`);
}

function keys(db: Db, argv: string[]): void {
  const user = selectUser(db, userKeysArgs(argv));
  printTable(["id", "name", "scopes", "created", "last used", "expires", "state"], listKeys(db, user.id).map((summary) => ({
    id: summary.id,
    name: summary.name,
    scopes: summary.scopes.join(","),
    created: day(summary.createdAt),
    "last used": day(summary.lastUsedAt),
    expires: day(summary.expiresAt),
    state: summary.revoked ? "revoked" : "active",
  })));
}

async function keyRevoke(web: WebAuth, db: Db, argv: string[]): Promise<void> {
  const { keyId } = userKeyRevokeArgs(argv);
  const owner = keyOwner(db, keyId);
  const user = owner === undefined ? undefined : findUser(db, owner);
  if (!user) throw new Error(`No API key has the id "${keyId}". See bun run user:keys -- --username <name>.`);
  const revoked = await revokeKey(web, db, user.id, keyId);
  console.error(`Revoked API key ${keyId} "${revoked?.name ?? ""}" of ${describe(user)}.`);
}

async function main(): Promise<void> {
  const [command, ...argv] = process.argv.slice(2);
  const { db, web } = openHost();
  switch (command) {
    case "add": return add(web, db, argv);
    case "passwd": return passwd(web, db, argv);
    case "rename": return rename(web, db, argv);
    case "list": return list(db, argv);
    case "key": return key(web, db, argv);
    case "keys": return keys(db, argv);
    case "key-revoke": return keyRevoke(web, db, argv);
    default:
      throw new Error("Usage: bun run user:add | user:passwd | user:rename | user:list | user:key | user:keys | user:key-revoke");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
