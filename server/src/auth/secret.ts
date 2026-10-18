import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SESSION_SECRET_FILE = "session-secret";

// Written once with owner-only permissions; deleting the file logs everybody out.
export function loadOrCreateSessionSecret(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, SESSION_SECRET_FILE);
  try {
    // `wx` fails when the file exists, so two starts never overwrite each other.
    writeFileSync(path, `${randomBytes(32).toString("base64url")}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  if ((statSync(path).mode & 0o077) !== 0) {
    throw new Error(`${path} is readable by other users. Run: chmod 600 ${path}`);
  }
  const secret = readFileSync(path, "utf8").trim();
  if (secret.length < 32) throw new Error(`${path} holds fewer than 32 characters. Delete it to make a new one.`);
  return secret;
}
