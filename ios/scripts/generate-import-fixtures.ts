// Writes the statement import fixtures for WorthnookKit tests from a real,
// seeded server whose model is ios/scripts/statement-model-stub.ts.
//
// Usage: bun ios/scripts/generate-import-fixtures.ts
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const serverDir = join(root, "server");
const fixtureDir = join(root, "ios/WorthnookKit/Tests/WorthnookKitTests/Fixtures");
const statement = readFileSync(join(root, "ios/WorthnookUITests/Fixtures/statement.csv"));
const temp = mkdtempSync(join(tmpdir(), "worthnook-import-fixtures-"));
const children: ChildProcess[] = [];

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const socket = net.createServer();
    socket.once("error", fail);
    socket.listen(0, "127.0.0.1", () => {
      const { port } = socket.address() as net.AddressInfo;
      socket.close(() => done(port));
    });
  });
}

async function waitFor(url: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { await fetch(url); return; } catch { await Bun.sleep(100); }
  }
  throw new Error(`${url} did not start`);
}

function write(name: string, json: unknown) {
  writeFileSync(join(fixtureDir, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
}

try {
  const modelPort = await freePort();
  const port = await freePort();
  const database = join(temp, "ledger.db");
  const environment = {
    ...process.env, WORTHNOOK_DB_PATH: database, WORTHNOOK_PORT: String(port), WORTHNOOK_REQUIRE_AUTH: "1",
    WORTHNOOK_BACKUP_DIR: join(temp, "backups"),
    WORTHNOOK_MODEL_BASE_URL: `http://127.0.0.1:${modelPort}/v1`, WORTHNOOK_MODEL_API_KEY: "stub", WORTHNOOK_MODEL_ID: "stub",
  };
  if (spawnSync("bun", ["run", "db:seed", "--", "--dev-passwords"], { cwd: serverDir, env: environment, stdio: "inherit" }).status !== 0) {
    throw new Error("Seed failed");
  }
  children.push(spawn("bun", [join(root, "ios/scripts/statement-model-stub.ts"), "--port", String(modelPort)], { stdio: "ignore" }));
  children.push(spawn("bun", ["src/index.ts"], { cwd: serverDir, env: environment, stdio: "ignore" }));
  const base = `http://127.0.0.1:${port}`;
  await waitFor(`${base}/api/v1/health`);

  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ username: "dev", password: "devpassword" }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  if (!login.ok || !cookie) throw new Error(`Login failed: ${login.status}`);
  const headers = { cookie, origin: base };
  const api = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${base}/api/v1/${path}`, { ...init, headers: { ...headers, ...init.headers } });
    return { status: response.status, json: await response.json() as Record<string, unknown> };
  };

  const { json: accountList } = await api("accounts");
  const account = (accountList.accounts as { id: string; name: string }[]).find((item) => item.name === "HDFC Savings");
  if (!account) throw new Error("The seed has no HDFC Savings account");
  // One row the ledger already holds, so the upload shows "Already in Worthnook".
  const recorded = await api("transactions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId: account.id, amountCents: -38_941, date: "2026-10-07", payeeName: "Swiggy" }),
  });
  if (recorded.status !== 201 && recorded.status !== 200) throw new Error(`Seeding the recorded row failed: ${JSON.stringify(recorded.json)}`);

  const upload = async (bytes: Uint8Array | Buffer, name: string) => {
    const form = new FormData();
    form.set("accountId", account.id);
    form.set("file", new File([bytes], name));
    return api("import/statements", { method: "POST", body: form });
  };
  const read = await upload(statement, "statement.csv");
  if (read.status !== 200) throw new Error(`Upload failed: ${JSON.stringify(read.json)}`);
  write("statement-upload", read.json);

  const rows = (read.json.rows as { status: string; bookable: boolean; line?: { lineId: string } }[])
    .flatMap((row) => row.line ? [{ line: row.line, bookable: row.bookable }] : []);
  const lines = rows.map((row) => row.line);
  const missing = rows.filter((row) => row.bookable).map((row) => row.line.lineId);
  const confirmed = await api("import/confirm", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId: account.id, lines, selectedMissingLineIds: missing }),
  });
  if (confirmed.status !== 200) throw new Error(`Confirm failed: ${JSON.stringify(confirmed.json)}`);
  write("statement-confirm", confirmed.json);

  const empty = await upload(new Uint8Array(), "empty.csv");
  if (empty.status !== 422) throw new Error(`Expected 422 for an empty file, got ${empty.status}`);
  write("error-statement-empty", empty.json);

  const pdfDir = join(temp, "pdf");
  if (spawnSync("bun", ["scripts/statement-fixtures.ts", "--out", pdfDir, "--password", "fixture-only"], { cwd: serverDir, stdio: "inherit" }).status !== 0) {
    throw new Error("Writing the protected PDF failed");
  }
  const locked = await upload(readFileSync(join(pdfDir, "hdfc-october-protected.pdf")), "locked.pdf");
  if (locked.status !== 422) throw new Error(`Expected 422 for a protected PDF, got ${locked.status}`);
  write("error-statement-password", locked.json);
  console.log(`Wrote statement fixtures to ${fixtureDir}`);
} finally {
  for (const child of children) child.kill();
  rmSync(temp, { recursive: true, force: true });
}
