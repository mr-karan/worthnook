import { expect, test, vi } from "vitest";

import { send, testApp } from "../test_support.ts";

test("settings read and change salary day and timezone", async () => {
  const { app } = testApp();
  expect((await send(app, "GET", "/api/v1/settings")).body).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "UTC", currencyLocked: false });
  const saved = await send(app, "PATCH", "/api/v1/settings", { salaryDay: 26, timezone: "Asia/Kolkata" });
  expect(saved.body).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 26, timezone: "Asia/Kolkata", currencyLocked: false });
  for (const body of [{ salaryDay: 29 }, { salaryDay: 0 }, { timezone: "Mars/Olympus" }, { currencyCode: "ZZZ" }]) {
    expect((await send(app, "PATCH", "/api/v1/settings", body)).status, JSON.stringify(body)).toBe(400);
  }
  const broken = await app.request("/api/v1/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: "{" });
  expect(broken.status).toBe(400);
  expect(((await broken.json()) as { code: string }).code).toBe("invalid_json");
  expect((await send(app, "GET", "/api/v1/settings")).body.salaryDay).toBe(26);
});

test("the household month follows the saved timezone and salary day; startDay previews without writing", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-09-25T20:00:00Z"));
    const { app } = testApp();
    expect((await send(app, "GET", "/api/v1/month")).body).toMatchObject({ month: "2026-09", today: "2026-09-25" });
    await send(app, "PATCH", "/api/v1/settings", { salaryDay: 26, timezone: "Asia/Kolkata" });
    expect((await send(app, "GET", "/api/v1/month")).body).toMatchObject({
      month: "2026-09", today: "2026-09-26", startDate: "2026-09-26", endDate: "2026-10-25",
    });
    expect((await send(app, "GET", "/api/v1/month?startDay=1")).body).toMatchObject({ month: "2026-09", startDate: "2026-09-01" });
    expect((await send(app, "GET", "/api/v1/settings")).body.salaryDay).toBe(26);
    for (const query of ["startDay=0", "startDay=29", "startDay=1.5", "endDay=25"]) {
      expect((await send(app, "GET", `/api/v1/month?${query}`)).status, query).toBe(400);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("the currency can change only while the ledger holds no amounts, and undo cannot get around that", async () => {
  const { app } = testApp();
  const patch = (body: object) => send(app, "PATCH", "/api/v1/settings", body);
  expect((await patch({ currencyCode: "jpy" })).body).toMatchObject({ currencyCode: "JPY", minorDigits: 0, currencyLocked: false });
  const [change] = (await send(app, "GET", "/api/v1/changes")).body.changes;
  const account = (await send(app, "POST", "/api/v1/accounts", { name: "Bank" })).body.account;

  expect((await patch({ salaryDay: 5 })).body.currencyLocked).toBe(true);
  expect(await patch({ currencyCode: "INR" })).toMatchObject({ status: 409, body: { code: "currency_locked" } });
  // Saving the form without touching the currency still works.
  expect((await patch({ currencyCode: "JPY", salaryDay: 6 })).status).toBe(200);
  expect(await send(app, "POST", "/api/v1/changes/undo", { id: change.id })).toMatchObject({ status: 409, body: { code: "currency_locked" } });

  await send(app, "DELETE", `/api/v1/accounts/${account.id}`);
  expect((await patch({ currencyCode: "INR" })).body).toMatchObject({ currencyCode: "INR", currencyLocked: false });

  // Bringing the yen account back would turn its yen into rupees.
  const recent = (await send(app, "GET", "/api/v1/changes")).body.changes as { id: number; operation: string }[];
  const undo = (operation: string) => send(app, "POST", "/api/v1/changes/undo", { id: recent.find(row => row.operation === operation)!.id });
  expect(await undo("delete_account")).toMatchObject({ status: 409, body: { error: "This change was made in JPY. The ledger now uses INR." } });
  expect((await undo("update_settings")).status).toBe(200);
  expect((await undo("delete_account")).status).toBe(200);
  expect((await send(app, "GET", "/api/v1/settings")).body).toMatchObject({ currencyCode: "JPY", currencyLocked: true });
});

test("a first budget can bring its own currency", async () => {
  const { app } = testApp();
  const created = await send(app, "POST", "/api/v1/bootstrap/apply", {
    id: crypto.randomUUID(), settings: { currencyCode: "USD" }, accounts: [{ key: "bank", name: "Bank", kind: "savings", openingBalanceCents: 100 }],
  });
  expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
  expect((await send(app, "GET", "/api/v1/settings")).body).toMatchObject({ currencyCode: "USD", currencyLocked: true });
});
