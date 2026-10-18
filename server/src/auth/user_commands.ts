import { parseArgs } from "node:util";

// Pure parts of scripts/users.ts so tests reach them without a terminal. A command refuses unnamed arguments so a password cannot ride on one.

const USER_ADD_USAGE = 'Usage: bun run user:add -- --username <name> --name "<Display Name>" [--password-stdin]';
const USER_PASSWD_USAGE = "Usage: bun run user:passwd -- --username <name> [--password-stdin]";
const USER_RENAME_USAGE = 'Usage: bun run user:rename -- --username <name> [--to <new username>] [--name "<New Display Name>"]';
const USER_LIST_USAGE = "Usage: bun run user:list";
export const USER_KEY_USAGE = "Usage: bun run user:key -- --username <name> --name <label> --scopes read,write [--expires-days <days>]";
const USER_KEYS_USAGE = "Usage: bun run user:keys -- --username <name>";
const USER_KEY_REVOKE_USAGE = "Usage: bun run user:key-revoke -- --id <key id>";

const PASSWORD_STDIN = "--password-stdin";

export type PasswordSource = "prompt" | "stdin";

function flags(argv: string[], names: readonly string[]): Record<string, string | undefined> {
  const options = Object.fromEntries(names.map((name) => [name, { type: "string" as const }]));
  const { values } = parseArgs({ args: argv, options, strict: true, allowPositionals: false });
  const read: Record<string, string | undefined> = {};
  for (const name of names) {
    const value = values[name];
    read[name] = typeof value === "string" ? value : undefined;
  }
  return read;
}

function passwordSource(argv: string[]): { rest: string[]; source: PasswordSource } {
  const rest = argv.filter((arg) => arg !== PASSWORD_STDIN);
  if (argv.length - rest.length > 1) throw new Error(`Give ${PASSWORD_STDIN} once.`);
  return { rest, source: rest.length === argv.length ? "prompt" : "stdin" };
}

function required(username: string | undefined, usage: string): string {
  if (!username) throw new Error(usage);
  return username;
}

export function userAddArgs(argv: string[]): { username: string; name: string; source: PasswordSource } {
  const { rest, source } = passwordSource(argv);
  const { username, name } = flags(rest, ["username", "name"]);
  if (!username || !name?.trim()) throw new Error(USER_ADD_USAGE);
  return { username, name: name.trim(), source };
}

export function userPasswdArgs(argv: string[]): { username: string; source: PasswordSource } {
  const { rest, source } = passwordSource(argv);
  const { username } = flags(rest, ["username"]);
  return { username: required(username, USER_PASSWD_USAGE), source };
}

export function userRenameArgs(argv: string[]): { username: string; to: string | undefined; name: string | undefined } {
  const { username, to, name } = flags(argv, ["username", "to", "name"]);
  const displayName = name?.trim();
  if (!to && !displayName) throw new Error(USER_RENAME_USAGE);
  return { username: required(username, USER_RENAME_USAGE), to: to || undefined, name: displayName || undefined };
}

export function userListArgs(argv: string[]): void {
  if (argv.length > 0) throw new Error(USER_LIST_USAGE);
}

export interface KeyArgs {
  username: string;
  name: string;
  scopes: string[];
  expiresInDays: number | undefined;
}

export function userKeyArgs(argv: string[]): KeyArgs {
  const { username, name, scopes, "expires-days": expiresDays } = flags(argv, ["username", "name", "scopes", "expires-days"]);
  if (!name || !scopes) throw new Error(USER_KEY_USAGE);
  return {
    username: required(username, USER_KEY_USAGE),
    name,
    scopes: scopes.split(",").map((scope) => scope.trim()),
    expiresInDays: expiresDays === undefined ? undefined : Number(expiresDays),
  };
}

export function userKeysArgs(argv: string[]): string {
  const { username } = flags(argv, ["username"]);
  return required(username, USER_KEYS_USAGE);
}

export function userKeyRevokeArgs(argv: string[]): { keyId: string } {
  const { id } = flags(argv, ["id"]);
  if (!id) throw new Error(USER_KEY_REVOKE_USAGE);
  return { keyId: id };
}

/** One line of stdin minus one trailing newline; undefined for more than one line. */
export function pipedPassword(text: string): string | undefined {
  const line = text.endsWith("\r\n") ? text.slice(0, -2) : text.endsWith("\n") ? text.slice(0, -1) : text;
  return /[\r\n]/.test(line) ? undefined : line;
}

export type KeyResult =
  | { kind: "typing"; value: string }
  | { kind: "done"; value: string }
  | { kind: "cancelled" };

export function applyKeys(value: string, chunk: string): KeyResult {
  let typed = value;
  for (const ch of chunk) {
    if (ch === "\r" || ch === "\n") return { kind: "done", value: typed };
    if (ch === "\u0003" || ch === "\u0004") return { kind: "cancelled" };
    if (ch === "\u007f" || ch === "\b") {
      typed = [...typed].slice(0, -1).join("");
      continue;
    }
    // A terminal sends an arrow or function key as one escape sequence; none of it is password text.
    if (ch === "\u001b") break;
    if (ch < " ") continue;
    typed += ch;
  }
  return { kind: "typing", value: typed };
}

export function readHiddenLine(prompt: string, input: NodeJS.ReadStream, output: NodeJS.WritableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    output.write(prompt);
    let value = "";
    const finish = (result: string | Error) => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const onData = (chunk: string) => {
      const result = applyKeys(value, chunk);
      if (result.kind === "cancelled") finish(new Error("Cancelled. No password was set."));
      else if (result.kind === "done") finish(result.value);
      else value = result.value;
    };
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.resume();
  });
}
