// Runs the real entry point, because exit codes and stderr shape are the contract scripts depend on.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
// A closed port on loopback: connection refused, immediately.
const UNREACHABLE = "http://127.0.0.1:1";

function worthnook(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [MAIN, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("help needs no configuration and no server", () => {
  it("prints command help with no server URL configured", () => {
    const r = worthnook(["tx", "add", "--help"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^Usage: worthnook tx add/);
    expect(r.stderr).toBe("");
  });

  it("prints command help when the server is unreachable", () => {
    const r = worthnook(["--server", UNREACHABLE, "accounts", "--help"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^Usage: worthnook accounts/);
  });
});

describe("exit codes", () => {
  it("exits 2 for an unknown flag on a list command, without contacting the server", () => {
    const r = worthnook(["--server", UNREACHABLE, "accounts", "--nonsense"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/Unknown option '--nonsense'/);
  });

  it("exits 2 for a global flag with a missing value and for a missing log note", () => {
    expect(worthnook(["--server"]).code).toBe(2);
    expect(worthnook(["--server", UNREACHABLE, "log"]).code).toBe(2);
  });

  it("exits 2 with setup help when no server URL is configured", () => {
    const r = worthnook(["accounts"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--server/);
    expect(r.stderr).toMatch(/--api-key-file/);
  });

  it("exits 1 when the server cannot be reached", () => {
    const r = worthnook(["--server", UNREACHABLE, "accounts"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/^worthnook: Could not reach/);
    expect(r.stdout).toBe("");
  });
});

describe("--json errors", () => {
  it("reports a missing or unknown command as JSON on stderr", () => {
    for (const args of [[], ["nonsense"]]) {
      const r = worthnook(["--json", ...args]);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe("");
      expect(JSON.parse(r.stderr)).toMatchObject({ code: "usage" });
    }
  });
  it("writes one JSON object to stderr and nothing to stdout", () => {
    const r = worthnook(["--json", "--server", UNREACHABLE, "accounts"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(JSON.parse(r.stderr)).toMatchObject({
      code: "unreachable", status: 0, error: expect.any(String),
    });
  });

  it("reports a usage error as JSON too", () => {
    const r = worthnook(["--json", "tx", "list", "--limit", "0"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr)).toMatchObject({ code: "usage" });
  });
});

describe("private API key file configuration", () => {
  it("accepts the flag before or after the command without printing the key", () => {
    const directory = mkdtempSync(join(tmpdir(), "worthnook-cli-process-"));
    const path = join(directory, "api-key");
    const key = "process-test-key-do-not-print";
    writeFileSync(path, key, { mode: 0o600 });
    try {
      for (const args of [
        ["--api-key-file", path, "accounts"],
        ["accounts", `--api-key-file=${path}`],
      ]) {
        const result = worthnook(["--server", UNREACHABLE, ...args]);
        expect(result.code).toBe(1);
        expect(result.stderr).toMatch(/Could not reach/);
        expect((result.stdout + result.stderr).includes(key)).toBe(false);
      }
      chmodSync(path, 0o644);
      const unsafe = worthnook(["--json", "--server", UNREACHABLE, "--api-key-file", path, "accounts"]);
      expect(unsafe.code).toBe(2);
      expect(unsafe.stdout).toBe("");
      expect(JSON.parse(unsafe.stderr)).toEqual({ code: "config", error: "--api-key-file must have permissions 0600. Run chmod 600 on the file." });
      expect(unsafe.stderr.includes(key)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns a safe JSON config error for a missing key file", () => {
    const result = worthnook(["--json", "--server", UNREACHABLE, "accounts", "--api-key-file", "/missing/cli-test/key"]);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      code: "config", error: "Cannot read --api-key-file. Check that the path names an accessible regular file.",
    });
  });

  it("requires a value and skips file access when command help is requested", () => {
    expect(worthnook(["accounts", "--api-key-file"]).code).toBe(2);
    const result = worthnook(["accounts", "--api-key-file", "/missing/cli-test/key", "--help"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Usage: worthnook accounts/);
    expect(result.stderr).toBe("");
  });
});
