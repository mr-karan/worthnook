import { describe, expect, it } from "vitest";

import { splitGlobalArgs } from "../src/args.ts";

describe("splitGlobalArgs", () => {
  it("pulls global flags from anywhere in argv", () => {
    const { global, rest } = splitGlobalArgs([
      "--json",
      "tx",
      "list",
      "--month",
      "2026-01",
    ]);
    expect(global).toEqual(["--json"]);
    expect(rest).toEqual(["tx", "list", "--month", "2026-01"]);
  });

  it("captures value flags in both --flag value and --flag=value forms", () => {
    expect(splitGlobalArgs(["--server", "http://x", "health"]).global).toEqual([
      "--server",
      "http://x",
    ]);
    expect(
      splitGlobalArgs(["health", "--api-key=secret"]).global,
    ).toEqual(["--api-key=secret"]);
    expect(splitGlobalArgs(["--api-key-file", "/private/key", "accounts"])).toEqual({
      global: ["--api-key-file", "/private/key"],
      rest: ["accounts"],
    });
    expect(splitGlobalArgs(["accounts", "--api-key-file=/private/key"])).toEqual({
      global: ["--api-key-file=/private/key"],
      rest: ["accounts"],
    });
  });

  it("leaves command flags with the command", () => {
    const { global, rest } = splitGlobalArgs([
      "tx",
      "list",
      "--json",
      "--limit",
      "10",
    ]);
    expect(global).toEqual(["--json"]);
    expect(rest).toEqual(["tx", "list", "--limit", "10"]);
  });

  it("treats --help before the command as global, after it as the command's", () => {
    expect(splitGlobalArgs(["--help"]).global).toEqual(["--help"]);
    const after = splitGlobalArgs(["tx", "add", "--help"]);
    expect(after.global).toEqual([]);
    expect(after.rest).toEqual(["tx", "add", "--help"]);
  });

  it("stops splitting at --", () => {
    const { rest } = splitGlobalArgs(["ask", "--", "--json", "is a literal"]);
    expect(rest).toEqual(["ask", "--", "--json", "is a literal"]);
  });
});
