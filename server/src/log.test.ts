import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { log, warnOfUnknownLevel } from "./log.ts";

const ENV_VAR = "WORTHNOOK_TEST_SECRET_TOKEN";

let originalLevel: string | undefined;

beforeEach(() => {
  originalLevel = process.env.WORTHNOOK_LOG_LEVEL;
  delete process.env.WORTHNOOK_LOG_LEVEL;
  delete process.env[ENV_VAR];
});

afterEach(() => {
  if (originalLevel === undefined) delete process.env.WORTHNOOK_LOG_LEVEL;
  else process.env.WORTHNOOK_LOG_LEVEL = originalLevel;
  delete process.env[ENV_VAR];
  vi.restoreAllMocks();
});

test("a value from a known secret env var never reaches a log line", () => {
  process.env[ENV_VAR] = "sekrit-value-12345";
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});

  // Logged under an unrelated field name: redaction must not rely on the field being called secret or token.
  log.info("test_event", { note: `contains sekrit-value-12345 inline` });

  const line = spy.mock.calls[0]?.[0] as string;
  expect(line).toBeDefined();
  expect(line).not.toContain("sekrit-value-12345");
  expect(line).toContain("[redacted]");
});

test("emits single-line JSON with time, level and event", () => {
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  log.info("some_event", { foo: "bar" });
  const line = spy.mock.calls[0]?.[0] as string;
  const parsed = JSON.parse(line) as Record<string, unknown>;
  expect(parsed.level).toBe("info");
  expect(parsed.event).toBe("some_event");
  expect(parsed.foo).toBe("bar");
  expect(typeof parsed.time).toBe("string");
});

test("debug is suppressed by default but shown when WORTHNOOK_LOG_LEVEL=debug", () => {
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  log.debug("hidden", {});
  expect(spy).not.toHaveBeenCalled();

  process.env.WORTHNOOK_LOG_LEVEL = "debug";
  log.debug("shown", {});
  expect(spy).toHaveBeenCalledTimes(1);
});

test("a level that does not exist is reported, and the server logs as usual", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  warnOfUnknownLevel();
  for (const level of ["info", "DEBUG"]) {
    process.env.WORTHNOOK_LOG_LEVEL = level;
    warnOfUnknownLevel();
  }
  expect(warn).not.toHaveBeenCalled();
  process.env.WORTHNOOK_LOG_LEVEL = "verbose";
  warnOfUnknownLevel();
  expect(JSON.parse(String(warn.mock.calls[0]![0])).message).toBe('config: WORTHNOOK_LOG_LEVEL must be one of debug, info, warn, error, got "verbose". Using info.');
});

test("WORTHNOOK_LOG_LEVEL=error suppresses warn and info", () => {
  process.env.WORTHNOOK_LOG_LEVEL = "error";
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  log.info("a", {});
  log.warn("b", {});
  log.error("c", {});

  expect(logSpy).not.toHaveBeenCalled();
  expect(warnSpy).not.toHaveBeenCalled();
  expect(errorSpy).toHaveBeenCalledTimes(1);
});
