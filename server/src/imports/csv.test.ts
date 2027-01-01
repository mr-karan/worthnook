import { expect, test } from "vitest";
import { csvOptions, readCsv } from "./csv.ts";

const columns = { date: 0, amount: 1, fixedAccount: "Bank" };
function read(value: string | Uint8Array, choices = {}, digits = 2) {
  return readCsv(typeof value === "string" ? Buffer.from(value) : value,
    csvOptions.parse({ currency: "INR", columns, delimiter: ";", ...choices }), digits, "2026-12-31");
}
test("BOM, preamble, quoted delimiters, escaped quotes, embedded newlines and physical row numbers", () => {
  const data = '\ufeffStatement\r\nDate;Out;In;Notes;Payee;Cleared\r\n31/01/2026;1.234,50;;"a;""b""\r\nc";Shop;N\r\n31/02/2026;;1;;;Y';
  const result = read(data, { headerRow: 2, dateOrder: "DMY", grouping: ".", decimal: ",", flipSign: true,
    columns: { date: 0, out: 1, in: 2, note: 3, payee: 4, cleared: 5, fixedAccount: "Bank" } });
  expect(result.columns[3]).toEqual({ name: "Notes", samples: ['a;"b"\r\nc', ""] });
  expect(result.entries).toMatchObject([{ row: 3, date: "2026-01-31", amountCents: 123450, cleared: false, payeeName: "Shop" }]);
  expect(result.refused).toMatchObject([{ row: 5, reason: expect.stringContaining("real date") }]);
  expect(read("\ufeffDate;Amount\n2026-01-01;1").columns[0]!.name).toBe("Date");
});

test("Windows-1252 must be chosen and a file without a header keeps the first entry", () => {
  const bytes = Buffer.from("12.31.2025\t-12\tCaf\xe9 \x80", "latin1");
  expect(() => read(bytes)).toThrow(/encoding/);
  const { entries } = read(bytes, { encoding: "windows-1252", delimiter: "\t", headerRow: 0, columns: { ...columns, payee: 2 }, dateOrder: "MDY" });
  expect(entries).toMatchObject([{ row: 1, payeeName: "Café €", date: "2025-12-31", amountCents: -1200 }]);
});

test.each([
  [0, "1,23,456", 123456], [2, "12,345,678.90", 1234567890], [2, "1,23,45,678.9", 1234567890],
  [3, "-0.019", -19], [2, "90,071,992,547,409.91", Number.MAX_SAFE_INTEGER], [0, "+15", 15],
])("%i digits, %s is exact", (digits, value, expected) => {
  expect(read("d;a\n2025-01-31;" + value, { grouping: "," }, digits).entries[0]?.amountCents).toBe(expected);
});
test.each([[0, "0.1"], [2, "0.001"], [2, "90071992547409.92"], [3, "1,23,4.555"], [2, "1e9"], [2, "1."], [2, "1,2,000"], [2, ""]])(
  "%i digits, %s cannot be read", (digits, value) => {
    expect(read("d;a\n2025-01-31;" + value, { grouping: "," }, digits).refused).toMatchObject([{ row: 2 }]);
  });
test("bad rows are named without shortening data or guessing a column", () => {
  const data = ["d;a;p;n;c", "2025-01-31;1;;;maybe", "2025-01-31;1;" + "x".repeat(201) + ";;",
    "2025-01-31;1;;" + "x".repeat(2001) + ";", "2025-01-31;1;short", '2025-01-31;1;"x"y;;', '2025-01-31;1;"open;;'];
  const { refused, entries } = read(data.join("\n"), { columns: { ...columns, payee: 2, note: 3, cleared: 4 } });
  expect(entries).toEqual([]);
  expect(refused.map(r => r.row)).toEqual([2, 3, 4, 5, 6, 7]);
  expect(refused.every(r => r.reason)).toBe(true);
  expect(read("d;o;i\n2025-01-31;1;2\n2025-01-31;;-2", { columns: { date: 0, out: 1, in: 2, fixedAccount: "Cash" } }).refused).toHaveLength(2);
});
test("reconciled counts as cleared, and a category carries its group", () => {
  const options = { columns: { ...columns, cleared: 2, categoryGroup: 3, category: 4 } };
  const { entries, refused } = read("d;a;c;g;n\n2025-01-31;1;Reconciled;Food;Other\n2025-01-31;1;Uncleared;;Other\n2025-01-31;1;Cleared;Food;\n" +
    `2025-01-31;1;;${"g".repeat(150)};${"n".repeat(150)}`, options);
  expect(entries.map(e => [e.cleared, e.category, e.grouped])).toEqual([[true, "Food: Other", { group: "Food", name: "Other" }], [false, "Other", undefined], [true, null, undefined]]);
  expect(refused).toMatchObject([{ row: 5, code: "bad_row", reason: expect.stringContaining("198") }]);
  expect(() => read("d;a\n2025-01-31;1", { columns: { ...columns, categoryGroup: 3 } })).toThrow("category column");
});
test("stop at 25,001 instead of importing a prefix", () => {
  expect(() => read("d;a\n" + "2025-01-01;1\n".repeat(25_001))).toThrow("25000");
});

test.each([
  ["DMY", "05/12/26", "2026-12-05"], ["MDY", "12/5/26", "2026-12-05"], ["YMD", "05 Dec 2026", "2026-12-05"], ["YMD", "5-Sept-26", "2026-09-05"],
  ["DMY", "December 5, 2026", "2026-12-05"], ["YMD", "2026-12-05T23:59:59Z", "2026-12-05"], ["DMY", "05/12/2026, 10:33 AM", "2026-12-05"],
])("%s reads %s", (dateOrder, date, expected) => {
  expect(read(`d;a\n${date};1`, { dateOrder }).entries[0]?.date).toBe(expected);
});
test.each([["YMD", "05/12/26"], ["DMY", "05 Foo 2026"], ["DMY", "31 Feb 2026"], ["DMY", "2026/12/05"], ["MDY", "2026/12/05"], ["DMY", "05/12/126"]])(
  "%s refuses %s", (dateOrder, date) => {
    expect(read(`d;a\n${date};1`, { dateOrder }).refused).toMatchObject([{ row: 2 }]);
  });
test.each([
  ["\u20b91,234.50", 123450], ["-\u20b9 12", -1200], ["\u20b9-12", -1200], ["12 INR", 1200], ["(12.50)", -1250], ["(\u20b912)", -1200],
  ["12.50 Dr", -1250], ["12.50CR", 1250],
])("amount %s is exact", (value, expected) => {
  expect(read("d;a\n2025-01-31;" + value, { grouping: "," }).entries[0]?.amountCents).toBe(expected);
});
test.each(["$12", "1\u20b92", "(12", "12)", "-12 Dr", "(-12)", "--12", "\u20b9", "12 USD", "12-"])("amount %s cannot be read", value => {
  expect(read("d;a\n2025-01-31;" + value).refused).toMatchObject([{ row: 2 }]);
});
test("blank lines and spare separators are ignored, and only chosen rows are left out", () => {
  const data = "d;a\n\n2025-01-31;1;;\n;\nTotal;1\n2025-01-31;2\n \n";
  expect(read(data)).toMatchObject({ total: 3, refused: [{ row: 5 }], entries: [{ row: 3 }, { row: 6 }] });
  const result = readCsv(Buffer.from(data), csvOptions.parse({ currency: "INR", columns, delimiter: ";" }), 2, "2026-12-31", [5, 6]);
  expect(result).toMatchObject({ refused: [], entries: [{ row: 3 }], skipped: [{ row: 5, reason: "Left out by you." }, { row: 6 }] });
  const open = readCsv(Buffer.from('d;a\n"2025-01-31;1\n2025-01-31;2'), csvOptions.parse({ currency: "INR", columns, delimiter: ";" }), 2, "2026-12-31", [2]);
  expect(open).toMatchObject({ refused: [{ row: 2 }], skipped: [] });
});

test("padded cells, endless columns and empty lines are refused quickly", () => {
  const spaces = " ".repeat(100_000), start = performance.now();
  for (const line of [`2025-01-31;1${spaces}x`, `2025-01-31;-${spaces}x`, `2025-01-31${spaces}x;1`, `2025-01-31 1${spaces}:;1`]) {
    expect(read("d;a\n" + line).refused).toMatchObject([{ row: 2, reason: expect.stringContaining("64") }]);
  }
  expect(read(`d;a\n2025-01-31;1${spaces}`).entries).toHaveLength(1);
  expect(() => read("d;a\n" + ";".repeat(1_000_000))).toThrow("200 columns");
  expect(() => read("d;a\n" + "\n".repeat(1_000_000))).toThrow("too many lines");
  expect(read(`d;${"x".repeat(100_000)}\n2025-01-31;${"1".repeat(100_000)}`).columns[1]).toEqual({ name: "x".repeat(200), samples: ["1".repeat(200)] });
  expect(performance.now() - start).toBeLessThan(1000);
});

test("every refused CSV issue carries a stable code", () => {
  expect(read("d;a\n").refused).toMatchObject([{ row: 1, code: "no_rows" }]);
  expect(read('d;"a"x\n2025-01-31;1').refused).toMatchObject([{ row: 1, code: "bad_header" }]);
  expect(read('d;"open\n2025-01-31;1').refused).toContainEqual(expect.objectContaining({ row: 1, code: "unclosed_quote" }));
  expect(read('d;a\n"2025-01-31;1\n2025-01-31;2').refused).toMatchObject([{ row: 2, code: "unclosed_quote" }]);
  expect(read("d;a\n Total ;1").refused).toMatchObject([{ row: 2, code: "bad_row", text: "Total, 1" }]);
});

test("an empty date is called empty", () => {
  expect(read("d;a\n ;1").refused).toMatchObject([{ row: 2, code: "bad_row", reason: "The date is empty." }]);
});

test("a payee printed by a bank becomes the shop, and the bank's line stays in the notes", () => {
  const { entries } = read("d;a;p;n\n2025-01-31;-1;UPI-SWIGGY-swiggy@icici-ICIC0000001-634512907745-UPI;\n2025-01-31;-1;RAZ*SWIGGY;Lunch\n2025-01-31;-1;Corner shop;",
    { columns: { ...columns, payee: 2, note: 3 } });
  expect(entries.map(e => [e.payeeName, e.notes])).toEqual([
    ["Swiggy", "UPI-SWIGGY-swiggy@icici-ICIC0000001-634512907745-UPI"], ["Swiggy", "Lunch"], ["Corner shop", null],
  ]);
});
