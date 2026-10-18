import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const server = process.env.WORTHNOOK_TEST_SERVER_URL;
const username = process.env.WORTHNOOK_TEST_USERNAME;
const password = process.env.WORTHNOOK_TEST_PASSWORD;
const origin = process.env.WORTHNOOK_TEST_ORIGIN;
const enabled = Boolean(server && username && password && origin);
const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const api = `${server?.replace(/\/$/, "")}/api/v1`;

interface KeyResponse {
  key: { id: string };
  secret: string;
}

interface AccountsResponse {
  accounts: { id: string; archived: boolean }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKeyResponse(value: unknown): value is KeyResponse {
  return isRecord(value) && isRecord(value.key)
    && typeof value.key.id === "string" && typeof value.secret === "string";
}

function isAccountsResponse(value: unknown): value is AccountsResponse {
  return isRecord(value) && Array.isArray(value.accounts)
    && value.accounts.every((account) => isRecord(account)
      && typeof account.id === "string" && typeof account.archived === "boolean");
}

async function responseJson<T>(response: Response, guard: (value: unknown) => value is T): Promise<T> {
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${JSON.stringify(body)}`);
  if (!guard(body)) throw new Error("The live server returned an unexpected response.");
  return body;
}

function cli(args: string[], keyFile: string) {
  if (!server) throw new Error("WORTHNOOK_TEST_SERVER_URL is required.");
  return spawnSync(process.execPath, [main, "--server", server, "--api-key-file", keyFile, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
  });
}

describe.skipIf(!enabled)("live dev server CLI writes", () => {
  it("creates once, refuses an ID retry, preserves the row, then deletes it", async () => {
    if (!server || !username || !password || !origin) throw new Error("Live server test configuration is incomplete.");
    const login = await fetch(`${api}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: origin },
      body: JSON.stringify({ username, password }),
    });
    const loginBody: unknown = await login.json();
    expect(login.ok, JSON.stringify(loginBody)).toBe(true);
    const cookies = login.headers.getSetCookie().map((cookie) => cookie.split(";", 1)[0]).join("; ");
    expect(cookies).not.toBe("");

    const keyResponse = await fetch(`${api}/keys`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: origin, Cookie: cookies },
      body: JSON.stringify({ name: `cli-integration-${randomUUID().slice(0, 8)}`, scopes: ["read", "write"] }),
    });
    const key = await responseJson(keyResponse, isKeyResponse);
    const keyDirectory = mkdtempSync(join(tmpdir(), "worthnook-cli-live-key-"));
    const keyFile = join(keyDirectory, "api-key");
    const id = randomUUID();
    try {
      writeFileSync(keyFile, key.secret, { mode: 0o600 });
      const accounts = await responseJson(await fetch(`${api}/accounts`, {
        headers: { "x-api-key": key.secret },
      }), isAccountsResponse);
      const accountId = accounts.accounts.find((account) => !account.archived)?.id;
      if (!accountId) throw new Error("The live server has no active account.");

      const created = cli(["tx", "add", "--amount", "12.34", "--account", accountId, "--id", id], keyFile);
      expect(created.status, created.stderr).toBe(0);

      const retry = cli(["tx", "add", "--amount", "99.99", "--account", accountId, "--id", id], keyFile);
      expect(retry.status).toBe(1);
      expect(retry.stderr).toContain("409");

      const storedResponse = await fetch(`${api}/transactions/${id}`, { headers: { "x-api-key": key.secret } });
      const storedBody: unknown = await storedResponse.json();
      const transaction = isRecord(storedBody) ? storedBody.transaction : undefined;
      if (!storedResponse.ok || !isRecord(transaction)
        || typeof transaction.amountCents !== "number") {
        throw new Error(`The live server returned an unexpected transaction: ${JSON.stringify(storedBody)}`);
      }
      const stored = transaction;
      expect(stored.amountCents).toBe(-1234);

      const deleted = cli(["tx", "rm", id, "--yes"], keyFile);
      expect(deleted.status, deleted.stderr).toBe(0);
    } finally {
      rmSync(keyDirectory, { recursive: true, force: true });
      await fetch(`${api}/transactions/${id}`, { method: "DELETE", headers: { "x-api-key": key.secret } });
      await fetch(`${api}/keys/${key.key.id}`, {
        method: "DELETE",
        headers: { Origin: origin, Cookie: cookies },
      });
    }
  });
});
