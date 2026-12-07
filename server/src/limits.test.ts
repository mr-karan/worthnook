import { expect, test } from "vitest";

import { NAME_MAX_CHARS, QUICK_ENTRY_TEXT_MAX_CHARS, TEXT_MAX_CHARS } from "./limits.ts";
import * as schema from "./db/schema.ts";
import { send, testApp } from "./test_support.ts";

/** The web client imports these bounds, so the server must enforce exactly them. */
test("the API enforces the limits the web client imports", async () => {
  const { app, db } = testApp({ ai: { enabled: true } });
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  const row = (extra: Record<string, unknown>) => send(app, "POST", "/api/v1/transactions", {
    accountId: "bank", amountCents: -100, date: "2026-09-01", ...extra,
  });
  expect((await row({ payeeName: "x".repeat(NAME_MAX_CHARS) })).status).toBe(201);
  expect((await row({ payeeName: "x".repeat(NAME_MAX_CHARS + 1) })).status).toBe(400);
  expect((await row({ notes: "x".repeat(TEXT_MAX_CHARS) })).status).toBe(201);
  expect((await row({ notes: "x".repeat(TEXT_MAX_CHARS + 1) })).status).toBe(400);
  expect((await send(app, "POST", "/api/v1/accounts", { name: "x".repeat(NAME_MAX_CHARS + 1) })).status).toBe(400);
  expect((await send(app, "POST", "/api/v1/ai/parse", { text: "x".repeat(QUICK_ENTRY_TEXT_MAX_CHARS + 1) })).status).toBe(400);
});
