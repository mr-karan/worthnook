// Starts a throwaway server on a copy of the frozen seed ledger, with a local fake model so AI paths are deterministic.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SERVER_DIR = resolve(import.meta.dir, "../../..");
const SERVER_TIMEOUT_MS = 20_000;

export interface Stack { baseUrl: string; statementCsv: string; stop: () => Promise<void> }

const env = (dataDir: string, extra: Record<string, string>) => ({
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  WORTHNOOK_DATA_DIR: dataDir,
  WORTHNOOK_DB_PATH: join(dataDir, "worthnook.db"),
  WORTHNOOK_TIMEZONE: "Asia/Kolkata",
  WORTHNOOK_DEFAULT_CURRENCY: "INR",
  WORTHNOOK_BACKUP_INTERVAL_HOURS: "0",
  ...extra,
});

/** Seeds the demo ledger once; every run copies this file, so all runs start from the same rows. */
export async function ensureSeed(seedPath: string) {
  if (existsSync(seedPath)) return;
  const dir = mkdtempSync(join(tmpdir(), "ux-seed-"));
  const proc = Bun.spawn(["bun", "scripts/seed-demo.ts", "--force", "--dev-passwords"], { cwd: SERVER_DIR, env: env(dir, {}), stdout: "ignore", stderr: "inherit" });
  if ((await proc.exited) !== 0) throw new Error("seeding the demo ledger failed");
  const checkpoint = Bun.spawn(["sqlite3", join(dir, "worthnook.db"), "PRAGMA wal_checkpoint(TRUNCATE);"], { stdout: "ignore" });
  await checkpoint.exited;
  mkdirSync(resolve(seedPath, ".."), { recursive: true });
  copyFileSync(join(dir, "worthnook.db"), seedPath);
  rmSync(dir, { recursive: true, force: true });
}

/** Answers the two prompts the core tasks reach: a statement chunk and a one-line expense note. */
function fakeModel(system: string, user: string): unknown {
  if (system.includes("list its transactions")) {
    const rows = [];
    let previous: number | null = null;
    const money = (s: string) => Number(s.replace(/,/g, ""));
    for (const raw of user.split("\n")) {
      const m = /^L(\d+)\| (.*)$/.exec(raw);
      if (!m) continue;
      // Empty cells are dropped from the line, so amount and balance are the last two cells.
      const cells = m[2]!.split(" | ").map((c) => c.trim());
      const date = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(cells[0] ?? "");
      if (!date || cells.length < 5) continue;
      const [, dd, mm, yy] = date;
      const amount = cells.at(-2)!;
      const balance = cells.at(-1)!;
      const credit = previous === null ? /SALARY|REFUND|CR-/.test(cells[1] ?? "") : money(balance) > previous;
      previous = money(balance);
      rows.push({
        line: Number(m[1]),
        date: `20${yy}-${mm}-${dd}`,
        description: cells[1],
        payee: null,
        amount,
        direction: credit ? "credit" : "debit",
        balance,
        reference: cells[2] ?? null,
      });
    }
    return { rows, openingBalance: null, closingBalance: null };
  }
  if (system.includes("one-line expense note")) {
    const quoted = /^<note>: (".*")$/m.exec(user)?.[1];
    const note = quoted ? String(JSON.parse(quoted)) : "";
    const amount = /(\d+(?:\.\d+)?)/.exec(note)?.[1];
    const payee = note.replace(/\d+(?:\.\d+)?/g, "").trim().split(/\s+/)[0] ?? null;
    return {
      amount_minor: amount ? Math.round(Number(amount) * 100) : null,
      is_income: false,
      payee: payee ? payee[0]!.toUpperCase() + payee.slice(1) : null,
      account_hint: null,
      category_hint: null,
      notes: null,
      date: null,
      currency: null,
      confidence: 0.9,
    };
  }
  return {};
}

export async function startStack(seedPath: string, port: number): Promise<Stack> {
  const dir = mkdtempSync(join(tmpdir(), "ux-run-"));
  copyFileSync(seedPath, join(dir, "worthnook.db"));

  const model = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
      const body = (await req.json()) as { messages: { role: string; content: unknown }[] };
      const text = (role: string) => body.messages.filter((m) => m.role === role).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      const answer = fakeModel(text("system"), text("user"));
      return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 0, completion_tokens: 0 } });
    },
  });

  const fixtures = join(dir, "fixtures");
  const fx = Bun.spawn(["bun", "scripts/statement-fixtures.ts", "--out", fixtures], { cwd: SERVER_DIR, stdout: "ignore", stderr: "inherit" });
  if ((await fx.exited) !== 0) throw new Error("statement fixtures failed");
  const statementCsv = readdirSync(fixtures).filter((f) => f.endsWith(".csv")).map((f) => join(fixtures, f))[0];
  if (!statementCsv) throw new Error("no statement CSV fixture");

  const baseUrl = `http://127.0.0.1:${port}`;
  const server = Bun.spawn(["bun", "src/index.ts"], {
    cwd: SERVER_DIR,
    env: env(dir, {
      WORTHNOOK_PORT: String(port),
      WORTHNOOK_HOST: "127.0.0.1",
      WORTHNOOK_REQUIRE_AUTH: "true",
      WORTHNOOK_PUBLIC_URL: baseUrl,
      WORTHNOOK_MODEL_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      WORTHNOOK_MODEL_API_KEY: "fake",
      WORTHNOOK_MODEL_ID: "fake",
    }),
    stdout: "ignore",
    stderr: "ignore",
  });

  const deadline = Date.now() + SERVER_TIMEOUT_MS;
  for (;;) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) break;
    } catch { /* Not listening yet. */ }
    if (Date.now() > deadline) throw new Error("server did not start");
    await Bun.sleep(100);
  }

  return {
    baseUrl,
    statementCsv,
    stop: async () => {
      server.kill();
      await server.exited;
      await model.stop(true);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
