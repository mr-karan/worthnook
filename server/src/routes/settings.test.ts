import { expect, test, vi } from "vitest";

import { send, testApp } from "../test_support.ts";

test("settings read the locked currency and change salary day and timezone", async () => {
  const { app } = testApp();
  expect((await send(app, "GET", "/api/v1/settings")).body).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "UTC" });
  const saved = await send(app, "PATCH", "/api/v1/settings", { salaryDay: 26, timezone: "Asia/Kolkata" });
  expect(saved.body).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 26, timezone: "Asia/Kolkata" });
  for (const body of [{ salaryDay: 29 }, { salaryDay: 0 }, { timezone: "Mars/Olympus" }, { currencyCode: "USD" }]) {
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
