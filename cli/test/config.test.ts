import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigError, resolveConfig } from "../src/config.ts";

const server = "https://worthnook.example.com";
const fixtureKey = "config-test-key";
let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "worthnook-cli-config-"));
  path = join(directory, "api-key");
  writeFileSync(path, `${fixtureKey}\n`, { mode: 0o600 });
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("resolveConfig", () => {
  it("loads a private key file and trims surrounding whitespace", () => {
    writeFileSync(path, `\n ${fixtureKey}\r\n`);
    expect(resolveConfig({ server: `${server}/`, apiKeyFile: path, json: true }, {})).toEqual({
      server, apiKey: fixtureKey, json: true,
    });
  });

  it("uses a file instead of a legacy environment key", () => {
    expect(resolveConfig({ apiKeyFile: path, json: false }, {
      WORTHNOOK_SERVER_URL: server,
      WORTHNOOK_API_KEY: "legacy-environment-key",
    }).apiKey).toBe(fixtureKey);
  });

  it("preserves legacy flags over environment values", () => {
    expect(resolveConfig({ server: `${server}/`, apiKey: "flag-key", json: true }, {
      WORTHNOOK_SERVER_URL: "https://other.example.com",
      WORTHNOOK_API_KEY: "environment-key",
    })).toEqual({ server, apiKey: "flag-key", json: true });
  });

  it("preserves legacy environment-only configuration", () => {
    expect(resolveConfig({ json: false }, {
      WORTHNOOK_SERVER_URL: server,
      WORTHNOOK_API_KEY: "environment-key",
    })).toEqual({ server, apiKey: "environment-key", json: false });
  });

  it("allows a public health probe or an auth-disabled server without a key", () => {
    expect(resolveConfig({ server, json: false }, {})).toEqual({ server, json: false });
  });

  it("requires a server even when a key file is supplied", () => {
    expect(() => resolveConfig({ apiKeyFile: path, json: false }, {})).toThrow(ConfigError);
    expect(() => resolveConfig({ json: false }, {})).toThrow("--server");
  });

  it("refuses two explicit credential sources", () => {
    expect(() => resolveConfig({ server, apiKeyFile: path, apiKey: "flag-key", json: false }, {}))
      .toThrow("Do not combine it with --api-key");
  });

  it.each(["", "\0bad", "missing", "api-key/child"])("refuses an invalid path %j", (input) => {
    const apiKeyFile = input === "" || input.includes("\0") ? input : join(directory, input);
    expect(() => resolveConfig({ server, apiKeyFile, json: false }, {})).toThrow(ConfigError);
  });

  it.each([0o644, 0o640, 0o666, 0o400, 0o700, 0o1600])("refuses mode %o", (mode) => {
    chmodSync(path, mode);
    expect(() => resolveConfig({ server, apiKeyFile: path, json: false }, {})).toThrow("permissions 0600");
  });

  it.each(["", " \r\n\t", "two\nkeys", "key\0value", "key\tvalue", "key\u007f"])("refuses invalid key content %j", (content) => {
    writeFileSync(path, content);
    expect(() => resolveConfig({ server, apiKeyFile: path, json: false }, {})).toThrow(ConfigError);
  });

  it("refuses a directory or symlink", () => {
    const link = join(directory, "link");
    symlinkSync(path, link);
    for (const apiKeyFile of [directory, link]) {
      expect(() => resolveConfig({ server, apiKeyFile, json: false }, {})).toThrow("regular file");
    }
  });

  it.each(["directory", "file"])("refuses a key in a checkout with a .git %s", (kind) => {
    const marker = join(directory, ".git");
    if (kind === "directory") mkdirSync(marker);
    else writeFileSync(marker, "gitdir: /unused/test-fixture");
    expect(() => resolveConfig({ server, apiKeyFile: path, json: false }, {})).toThrow("outside any Git checkout");
  });

  it("detects a checkout reached through a parent symlink", () => {
    const checkout = join(directory, "checkout");
    mkdirSync(checkout);
    mkdirSync(join(checkout, ".git"));
    writeFileSync(join(checkout, "api-key"), fixtureKey, { mode: 0o600 });
    const link = join(directory, "parent-link");
    symlinkSync(checkout, link);
    expect(() => resolveConfig({ server, apiKeyFile: join(link, "api-key"), json: false }, {}))
      .toThrow("outside any Git checkout");
  });
});
