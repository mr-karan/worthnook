import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "vitest";

import { addApp, type AppAccess } from "./auth/apps.ts";
import { send, testApp } from "./test_support.ts";

const example = resolve(import.meta.dirname, "../../examples/bill-calendar");
const undo: (() => unknown)[] = [];
afterEach(async () => { for (const step of undo.splice(0).reverse()) await step(); });

/** Runs the example as its README says, against a real server. */
async function run(access: AppAccess) {
  const { app, db } = testApp({ requireAuth: true });
  const { body: { token: owner } } = await send(app, "POST", "/api/v1/auth/setup", { username: "asha", password: "local fixture password" });
  const post = async (path: string, body: object) => (await send(app, "POST", "/api/v1/" + path, body, { authorization: "Bearer " + owner })).body;
  const { account } = await post("accounts", { name: "Bank" });
  const bill = { accountId: account.id, cadence: "monthly", nextDueDate: "2026-08-05" };
  await post("bills", { ...bill, name: "Rent, flat; " + "é".repeat(60), amountCents: -18_000_50, remindDaysBefore: 2, autopay: true });
  await post("bills", { ...bill, name: "Salary", amountCents: 60_000_00 });
  await post("bills", { ...bill, name: "Old gym", amountCents: -900_00, active: false });
  await post("bills", { ...bill, name: "Phone", amountCents: -499_00, remindDaysBefore: 0 });

  const paths: string[] = [];
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: request => { paths.push(new URL(request.url).pathname); return app.fetch(request); } });
  const folder = mkdtempSync(join(tmpdir(), "bill-calendar-"));
  undo.push(() => server.stop(true), () => rmSync(folder, { recursive: true }));
  const file = join(folder, "bills.ics");
  const child = Bun.spawn(["bun", "bill-calendar.ts", file], {
    cwd: example, stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env.PATH!, WORTHNOOK_URL: server.url.origin, WORTHNOOK_TOKEN: addApp(db, { name: "Calendar", access }).token },
  });
  const [out, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { file, out, error, code, paths };
}

test("the example app turns bills into a calendar with read access to bills only", async () => {
  const { file, out, error, code, paths } = await run({ bills: "read" });
  expect([code, error]).toEqual([0, ""]);
  expect(out).toBe(`Wrote 2 bills to ${file}.\n`);
  expect(paths.sort()).toEqual(["/api/v1/bills", "/api/v1/settings"]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const raw = readFileSync(file, "utf8");
  for (const line of raw.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  const text = raw.replaceAll("\r\n ", "");
  expect(text).toMatch(/SUMMARY:Rent\\, flat\\; é{60}: ₹18\\,000\.5/);
  expect(text).toContain("DTSTART;VALUE=DATE:20260805");
  expect(text).toContain("DESCRIPTION:Paid from Bank\\, automatically");
  expect(text.match(/TRIGGER:.*/g)).toEqual(expect.arrayContaining(["TRIGGER:-PT39H", "TRIGGER:PT9H"]));
  expect(text).not.toMatch(/Salary|Old gym/);
});

test("without access to bills the example says what is wrong and writes nothing", async () => {
  const { file, error, code } = await run({ reports: "read" });
  expect([code, error]).toEqual([1, "This app needs more access. The owner can change it in Worthnook.\n"]);
  expect(() => statSync(file)).toThrow();
});
