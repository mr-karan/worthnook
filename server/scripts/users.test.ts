import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";

import { createUser, hashPassword, signup, verifyLogin } from "../src/auth/owner.ts";
import { migrateAndLog } from "../src/db/migrate.ts";
import * as schema from "../src/db/schema.ts";

const old = "a fictional old password", next = "a fictional new password";
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "worthnook-users-")); });
afterEach(() => rmSync(dir, { recursive: true }));

// Drive the command through a real terminal, answering each prompt once it appears.
async function reset(answers: string[], expected = next) {
  const path = join(dir, "test.db");
  const sqlite = new Database(path);
  const db = drizzle(sqlite, { schema });
  migrateAndLog(db, sqlite);
  createUser(db, signup.parse({ username: "asha", password: old }), await hashPassword(old), "owner");
  let shown = "", sent = 0;
  const prompts = ["New password: ", "Type it again: "];
  const child = Bun.spawn(["bun", "scripts/users.ts", "passwd"], {
    env: { ...process.env, WORTHNOOK_DB_PATH: path, WORTHNOOK_DATA_DIR: dir },
    terminal: {
      data(terminal, bytes) {
        shown += Buffer.from(bytes).toString();
        const prompt = prompts[sent];
        if (!prompt || !shown.includes(prompt)) return;
        const answer = Buffer.from(answers[sent++] + "\r");
        // Two writes, so a character's bytes can arrive in separate chunks.
        terminal.write(answer.subarray(0, 1));
        setTimeout(() => terminal.write(answer.subarray(1)), 20);
      },
    },
  });
  const code = await child.exited;
  const works = async (password: string) => Boolean(await verifyLogin(db, "asha", password));
  const result = { code, shown, old: await works(old), next: await works(expected) };
  sqlite.close();
  return result;
}

test("typing the same new password twice replaces the old one", async () => {
  const result = await reset([next, next]);
  expect(result.shown).toContain("Password changed.");
  expect(result).toMatchObject({ code: 0, old: false, next: true });
  expect(result.shown).not.toContain(next);
});

test("two different entries change nothing", async () => {
  const result = await reset([next, "a different password"]);
  expect(result.shown).toContain("The two entries differ. Nothing was changed.");
  expect(result).toMatchObject({ code: 1, old: true, next: false });
});

test("accents, emoji and either backspace key edit whole characters", async () => {
  const typed = "\u00e9 fictional\u{1f600}\u007f passwordx\b";
  const result = await reset([typed, typed], "\u00e9 fictional password");
  expect(result).toMatchObject({ code: 0, old: false, next: true });
});

test.each([["Ctrl-C", "\u0003"], ["Ctrl-D", "\u0004"]])("%s at the second prompt changes nothing", async (_, key) => {
  const result = await reset([next, key]);
  expect(result.shown).toContain("Cancelled. Nothing was changed.");
  expect(result).toMatchObject({ code: 1, old: true, next: false });
});

test("a short password is refused in plain words", async () => {
  const result = await reset(["short", "short"]);
  expect(result.shown).toContain("Use 8 to 256 characters. Nothing was changed.");
  expect(result).toMatchObject({ code: 1, old: true, next: false });
});
