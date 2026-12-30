import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { send, testApp } from "../test_support.ts";
import { sendNewAlerts } from "./send.ts";

const noon = new Date("2026-12-26T12:00:00Z");
const config = { telegram: { botToken: "123:secret", chatId: "42" }, publicUrl: "https://budget.example" };
const messages: string[] = [];
let status = 200;

beforeEach(() => {
  vi.useFakeTimers({ now: noon, toFake: ["Date"] });
  messages.length = 0;
  status = 200;
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    expect(url).toBe("https://api.telegram.org/bot123:secret/sendMessage");
    if (status === 200) messages.push(JSON.parse(init.body).text);
    return new Response("{}", { status });
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function ledger() {
  const { app, db } = testApp();
  const post = async (path: string, body: unknown, method = "POST") => {
    const response = await send(app, method, "/api/v1/" + path, body);
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
    return response.body;
  };
  const alerts = async () => (await send(app, "GET", "/api/v1/alerts")).body.alerts.map((alert: { text: string }) => alert.text);
  const accountId = (await post("accounts", { name: "HDFC", kind: "checking", openingBalanceCents: 10_000_00 })).account.id;
  const groupId = (await post("category-groups", { name: "Needs" })).group.id;
  const categoryId = (await post("categories", { name: "Rent", groupId })).category.id;
  return { db, post, alerts, accountId, categoryId };
}

test("alerts cover bills due, late bills, short accounts, overspending and money that isn't there", async () => {
  const { post, alerts, accountId, categoryId } = await ledger();
  expect(await alerts()).toEqual([]);
  const bill = { accountId, categoryId, cadence: "monthly", remindDaysBefore: 3 };
  await post("bills", { ...bill, name: "Rent", amountCents: -8_000_50, nextDueDate: "2026-12-29" });
  await post("bills", { ...bill, name: "Later", amountCents: -1_00, nextDueDate: "2026-12-30" });
  expect(await alerts()).toEqual(["Rent, ₹8,000.50, is due on 29 Dec. Its envelope is ₹8,000.50 short."]);
  await post("budget/assign", { month: "2026-12", categoryId, assignedCents: 12_000_00 });
  expect(await alerts()).toEqual(["Rent, ₹8,000.50, is due on 29 Dec.", "You have assigned ₹2,000 more than you have."]);
  await post("bills", { ...bill, name: "School", categoryId: null, amountCents: -1_50_000_00, nextDueDate: "2026-12-20" });
  await post("budget/assign", { month: "2026-12", categoryId, assignedCents: 0 });
  await post("transactions", { accountId, categoryId, amountCents: -500_00, date: "2026-12-26", payeeName: "Landlord" });
  expect(await alerts()).toEqual([
    "School, ₹1,50,000, was due on 20 Dec.",
    "HDFC will be ₹1,40,500 short today, for School.",
    "Rent, ₹8,000.50, is due on 29 Dec. Its envelope is ₹8,000.50 short.",
    "Rent needs ₹500 from Ready to Assign.",
  ]);
});

test("spending that Ready to Assign cannot cover is overspent", async () => {
  const { post, alerts, accountId, categoryId } = await ledger();
  const other = (await post("categories", { name: "Savings", groupId: (await post("category-groups", { name: "Later" })).group.id })).category.id;
  await post("budget/assign", { month: "2026-12", categoryId: other, assignedCents: 9_800_00 });
  await post("transactions", { accountId, categoryId, amountCents: -500_00, date: "2026-12-26", payeeName: "Shop" });
  expect(await alerts()).toEqual(["Rent is overspent by ₹500."]);
});

test("each alert is sent once by day, retried after a failure, and sent again if it returns", async () => {
  const { db, post, accountId, categoryId } = await ledger();
  const spend = (amountCents: number) => post("transactions", { accountId, categoryId, amountCents, date: "2026-12-26", payeeName: "Shop" });
  await sendNewAlerts(db, config, noon);
  expect(messages).toEqual([]);
  await spend(-500_00);
  await sendNewAlerts(db, config, new Date("2026-12-26T21:00:00Z"));
  await sendNewAlerts(db, config, new Date("2026-12-26T08:59:00Z"));
  status = 500;
  await expect(sendNewAlerts(db, config, noon)).rejects.toThrow(/^Telegram answered 500$/);
  expect(messages).toEqual([]);
  status = 200;
  await sendNewAlerts(db, config, noon);
  await spend(-100_00);
  await sendNewAlerts(db, config, noon);
  expect(messages).toEqual(["Worthnook\n• Rent needs ₹500 from Ready to Assign.\nhttps://budget.example/app/"]);
  await post("budget/assign", { month: "2026-12", categoryId, assignedCents: 600_00 });
  await sendNewAlerts(db, config, noon);
  await spend(-1_00);
  await sendNewAlerts(db, config, noon);
  expect(messages).toHaveLength(2);
  expect(messages[1]).toContain("Rent needs ₹1 from Ready to Assign.");
});
