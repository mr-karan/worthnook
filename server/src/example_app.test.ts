import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "vitest";

import { addApp, type AppAccess } from "./auth/apps.ts";
import { send, testApp } from "./test_support.ts";

const examples = resolve(import.meta.dirname, "../../examples");
const undo: (() => unknown)[] = [];
afterEach(async () => { for (const step of undo.splice(0).reverse()) await step(); });

/** A real server with an owner, and what an example needs to use it. */
async function serve() {
  const { app, db } = testApp({ requireAuth: true });
  const { body: { token: owner } } = await send(app, "POST", "/api/v1/auth/setup", { username: "asha", password: "local fixture password" });
  const call = async (method: string, path: string, body?: object) => {
    const reply = await send(app, method, "/api/v1/" + path, body, { authorization: "Bearer " + owner });
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    return reply.body;
  };
  const paths: string[] = [];
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: request => { paths.push(new URL(request.url).pathname); return app.fetch(request); } });
  const folder = mkdtempSync(join(tmpdir(), "example-app-"));
  undo.push(() => server.stop(true), () => rmSync(folder, { recursive: true }));
  /** Runs an example as its README says, in a folder of its own. */
  const start = async (file: string, access: AppAccess, args: string[] = [], env = {}) => {
    const child = Bun.spawn(["bun", join(examples, file), ...args], {
      cwd: folder, stdout: "pipe", stderr: "pipe",
      env: { PATH: process.env.PATH!, LANG: "en_US.UTF-8", WORTHNOOK_URL: server.url.origin, WORTHNOOK_TOKEN: addApp(db, { name: "Example", access }).token, ...env },
    });
    const [out, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { out, error, code };
  };
  return { db, call, paths, server, folder, start };
}

async function billCalendar(access: AppAccess) {
  const { call, paths, folder, start } = await serve();
  const { account } = await call("POST", "accounts", { name: "Bank" });
  const bill = { accountId: account.id, cadence: "monthly", nextDueDate: "2026-08-05" };
  await call("POST", "bills", { ...bill, name: "Rent, flat; " + "é".repeat(60), amountCents: -18_000_50, remindDaysBefore: 2, autopay: true });
  await call("POST", "bills", { ...bill, name: "Salary", amountCents: 60_000_00 });
  await call("POST", "bills", { ...bill, name: "Old gym", amountCents: -900_00, active: false });
  await call("POST", "bills", { ...bill, name: "Phone", amountCents: -499_00, remindDaysBefore: 0 });
  paths.length = 0;
  const file = join(folder, "bills.ics");
  return { file, paths, ...await start("bill-calendar/bill-calendar.ts", access, [file]) };
}

test("the example app turns bills into a calendar with read access to bills only", async () => {
  const { file, out, error, code, paths } = await billCalendar({ bills: "read" });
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
  const { file, error, code } = await billCalendar({ reports: "read" });
  expect([code, error]).toEqual([1, "This app needs more access. The owner can change it in Worthnook.\n"]);
  expect(() => statSync(file)).toThrow();
});

test("round-up moves the change from each new purchase once, and an undo takes it all back", async () => {
  const { call, start, folder } = await serve();
  const { account } = await call("POST", "accounts", { name: "Bank", openingBalanceCents: 50_000_00 });
  const { group } = await call("POST", "category-groups", { name: "Everyday" });
  const [food, taxi, trip] = await Promise.all(["Groceries", "Taxi", "Vacation"].map(async name =>
    (await call("POST", "categories", { groupId: group.id, name })).category.id as string));
  const { month, period } = await call("GET", "budget/plan");
  await call("POST", "budget/assign", { categoryId: food, month, assignedCents: 1_000_00 });
  const buy = (categoryId: string | undefined, amountCents: number) =>
    call("POST", "transactions", { accountId: account.id, categoryId, date: period.startDate, payeeName: "Shop", amountCents });
  const assigned = async () => {
    const { groups } = await call("GET", "budget/plan");
    const rows = groups.flatMap((row: any) => row.categories);
    return [food, taxi, trip].map(id => rows.find((row: any) => row.categoryId === id).assignedCents);
  };
  const run = (access: AppAccess = { transactions: "read", plan: "change" }) => start("round-up/round-up.mjs", access, ["Vacation", "10"]);

  await buy(food, -342_00);
  expect(await run()).toEqual({ code: 0, error: "", out: "Ready. The next run rounds up purchases logged after this one.\n" });
  expect(statSync(join(folder, "round-up.json")).mode & 0o777).toBe(0o600);

  // ₹8 and ₹9.50 go. An even amount, a refund, one without a category and one with nothing left don't.
  for (const amount of [-42_00, -10_50, -50_00, 33_00]) await buy(food, amount);
  await buy(undefined, -77_00);
  await buy(taxi, -95_00);
  expect(await run()).toEqual({ code: 0, error: "", out: "Moved ₹17.50 from Groceries to Vacation.\nTaxi has too little left to move ₹5.00.\n" });
  expect(await assigned()).toEqual([982_50, 0, 17_50]);
  expect(await run()).toEqual({ code: 0, error: "", out: "" });
  expect(await assigned()).toEqual([982_50, 0, 17_50]);

  const { apps } = await call("GET", "tokens/apps");
  for (const { id } of apps) await call("POST", `tokens/apps/${id}/undo`);
  expect(await assigned()).toEqual([1_000_00, 0, 0]);

  await buy(food, -1_00);
  expect(await run({ transactions: "read", plan: "read" })).toMatchObject({ code: 1, error: "This app needs more access. The owner can change it in Worthnook.\n" });
  expect(await assigned()).toEqual([1_000_00, 0, 0]);
});

test("the weekly note compares two weeks from reports alone and sends the note", async () => {
  const { call, start, paths } = await serve();
  const { account } = await call("POST", "accounts", { name: "Bank" });
  const { group } = await call("POST", "category-groups", { name: "Everyday" });
  const { category } = await call("POST", "categories", { groupId: group.id, name: "Groceries" });
  const { timezone } = await call("GET", "settings");
  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: timezone }) + "T00:00:00Z").getTime();
  for (const [ago, amountCents, categoryId] of [[0, -300_00, category.id], [6, -200_00], [7, -900_00, category.id], [14, -5_000_00, category.id]] as const) {
    await call("POST", "transactions", { accountId: account.id, categoryId, payeeName: "Shop", amountCents, date: new Date(today - ago * 86_400_000).toISOString().slice(0, 10) });
  }
  const notes: string[] = [];
  const topic = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async request => { notes.push(request.headers.get("title") + "\n" + await request.text()); return new Response(); } });
  undo.push(() => topic.stop(true));
  paths.length = 0;

  const note = "₹500 spent in the last 7 days, ₹400 less than the 7 days before.\nGroceries: ₹300\nUncategorised: ₹200";
  expect(await start("weekly-note/weekly-note.mjs", { reports: "read" })).toEqual({ code: 0, error: "", out: note + "\n" });
  expect(new Set(paths)).toEqual(new Set(["/api/v1/settings", "/api/v1/reports/period"]));
  expect(await start("weekly-note/weekly-note.mjs", { reports: "read" }, [], { NTFY_URL: topic.url.href })).toEqual({ code: 0, error: "", out: "Sent.\n" });
  expect(notes).toEqual(["Your week\n" + note]);
});

test("the wall display asks only for what an app that reads the plan may have", async () => {
  const { db, server } = await serve();
  const page = readFileSync(join(examples, "left-to-spend/index.html"), "utf8");
  const wanted = [...page.matchAll(/open\("([^"]+)"\)/g)].map(([, path]) => path!);
  expect(new Set(wanted)).toEqual(new Set(["settings", "budget/plan", "events"]));
  const headers = { authorization: "Bearer " + addApp(db, { name: "Wall", access: { plan: "read" } }).token, origin: "null" };
  for (const path of wanted) {
    const reply = await fetch(new URL("/api/v1/" + path, server.url), { headers });
    // The page is opened as a file, so the browser needs this to hand over the reply.
    expect([path, reply.status, reply.headers.get("access-control-allow-origin")]).toEqual([path, 200, "*"]);
    await reply.body?.cancel();
  }
  // It asks for the token each time and keeps it nowhere.
  expect(page).not.toMatch(/localStorage|sessionStorage|document\.cookie|wnk_/);
});

test.each([["KWD", 500, "KWD\u00a00.500", "KWD\u00a09.500"], ["JPY", 500, "¥500", ""]])("amounts in %s keep its decimals", async (currencyCode, spent, shown, moved) => {
  const { call, start } = await serve();
  await call("PATCH", "settings", { currencyCode });
  const { account } = await call("POST", "accounts", { name: "Bank", openingBalanceCents: 1_000_000 });
  const { group } = await call("POST", "category-groups", { name: "Everyday" });
  const [food] = await Promise.all(["Groceries", "Vacation"].map(async name => (await call("POST", "categories", { groupId: group.id, name })).category.id));
  const { month } = await call("GET", "budget/plan");
  await call("POST", "budget/assign", { categoryId: food, month, assignedCents: 100_000 });
  const { timezone } = await call("GET", "settings");
  const roundUp = () => start("round-up/round-up.mjs", { transactions: "read", plan: "change" }, ["Vacation", "10"]);
  await roundUp();
  await call("POST", "transactions", { accountId: account.id, categoryId: food, payeeName: "Tea", amountCents: -spent, date: new Date().toLocaleDateString("en-CA", { timeZone: timezone }) });
  expect((await start("weekly-note/weekly-note.mjs", { reports: "read" })).out).toContain(`Groceries: ${shown}\n`);
  expect(await roundUp()).toEqual({ code: 0, error: "", out: moved && `Moved ${moved} from Groceries to Vacation.\n` });
});
