import { expect, test } from "vitest";

import { detectCsv, formatEntryDate, parseDateInOrder } from "./detect";

const utf8 = (text: string) => new TextEncoder().encode(text);

test("US file: MDY dates and $-free amounts", () => {
  const csv = [
    "Date,Description,Amount,Category",
    "01/25/2026,Corner Market,-42.50,Groceries",
    "02/14/2026,Employer,3200.00,Salary",
    "03/05/2026,Transit,-15.00,Transport",
  ].join("\n");
  const detected = detectCsv(utf8(csv), "checking.csv", 2);
  expect(detected.encoding).toBe("utf-8");
  expect(detected.delimiter).toBe(",");
  expect(detected.headerRow).toBe(1);
  expect(detected.dateOrder).toBe("MDY");
  expect(detected.dateOrderAmbiguous).toBe(false);
  expect(detected.decimal).toBe(".");
  expect(detected.grouping).toBe("");
  expect(detected.columns).toMatchObject({
    date: 0,
    payee: 1,
    amountMode: "single",
    amount: 2,
    category: 3,
    accountMode: "fixed",
    fixedAccount: "checking",
  });
});

test("European file: semicolon delimiter and 1.234,50 amounts", () => {
  const csv = [
    "Datum;Payee;Betrag;Notes",
    "31.01.2026;Bakery;-12,50;Morning bread",
    "15.02.2026;Landlord;-1.234,50;Monthly rent",
    "28.02.2026;Employer;2.500,00;Pay",
  ].join("\n");
  const detected = detectCsv(utf8(csv), "eur-bank.csv", 2);
  expect(detected.delimiter).toBe(";");
  expect(detected.headerRow).toBe(1);
  expect(detected.dateOrder).toBe("DMY");
  expect(detected.dateOrderAmbiguous).toBe(false);
  expect(detected.decimal).toBe(",");
  expect(detected.grouping).toBe(".");
  expect(detected.columns).toMatchObject({
    date: 0,
    payee: 1,
    amountMode: "single",
    amount: 2,
    note: 3,
  });
});

test("Indian bank file: 01/12/26 with clear DMY row, separate debit and credit, 1,23,456.00 grouping", () => {
  const csv = [
    "Statement for Savings Account",
    "",
    "Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance",
    '01/12/26,Salary,,"1,23,456.00","2,00,000.00"',
    '25/12/26,Rent,"18,000.00",,"1,82,000.00"',
  ].join("\n");
  const detected = detectCsv(utf8(csv), "savings.csv", 2);
  expect(detected.delimiter).toBe(",");
  expect(detected.headerRow).toBe(3);
  expect(detected.dateOrder).toBe("DMY");
  expect(detected.dateOrderAmbiguous).toBe(false);
  expect(detected.decimal).toBe(".");
  expect(detected.grouping).toBe(",");
  expect(detected.columns).toMatchObject({
    date: 0,
    payee: 1,
    amountMode: "split",
    out: 2,
    in: 3,
    accountMode: "fixed",
    fixedAccount: "savings",
  });
});

test("app export with an account column, transfer column, and ISO dates", () => {
  const csv = [
    "Date,Account,Payee,Category,Amount,Cleared,Notes,Transfer Account",
    "2026-12-05,Current,Cafe,Dining,-310.00,Y,Coffee,",
    "2026-12-06,Current,,, -5000.00,Y,Card bill,Credit Card",
  ].join("\n");
  const detected = detectCsv(utf8(csv), "export.csv", 2);
  expect(detected.delimiter).toBe(",");
  expect(detected.headerRow).toBe(1);
  expect(detected.dateOrder).toBe("YMD");
  expect(detected.dateOrderAmbiguous).toBe(false);
  expect(detected.columns).toMatchObject({
    date: 0,
    accountMode: "column",
    account: 1,
    payee: 2,
    category: 3,
    amountMode: "single",
    amount: 4,
    cleared: 5,
    note: 6,
    transferAccount: 7,
  });
});

test("a YNAB register maps its group, category and cleared columns", () => {
  const csv = '"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"\r\n'
    + '"Visa","","12/24/2026","Grocer","Food: Groceries","Food","Groceries","","$1,080.00","$0.00","Uncleared"\r\n'
    + '"Checking","","10/01/2026","Employer","Inflow: Ready to Assign","Inflow","Ready to Assign","","$0.00","$5,000.00","Reconciled"\r\n';
  expect(detectCsv(utf8("\ufeff" + csv), "register.csv", 2)).toMatchObject({ dateOrder: "MDY", decimal: ".", grouping: ",",
    columns: { account: 0, date: 2, payee: 3, categoryGroup: 5, category: 6, note: 7, out: 8, in: 9, cleared: 10 }, fromYnab: true });
  expect(detectCsv(utf8("Date,Payee,Amount\n2026-12-24,Transfer : Savings,-5\n"), "x.csv", 2).fromYnab).toBe(true);
  expect(detectCsv(utf8("Date,Payee,Amount\n2026-12-24,Transfer to Savings,-5\n"), "x.csv", 2).fromYnab).toBe(false);
  expect(detectCsv(utf8("Date,Amount,Category Group\n2026-12-24,5,Food\n"), "x.csv", 2).columns.categoryGroup).toBeUndefined();
});

test("dates that can be read both as DMY and MDY are marked ambiguous and never guessed", () => {
  const csv = [
    "Date,Narration,Withdrawal Amt.,Deposit Amt.",
    '01/12/26,Salary,,"1,23,456.00"',
    '05/06/26,Groceries,"2,450.00",',
  ].join("\n");
  const detected = detectCsv(utf8(csv), "ambiguous.csv", 2);
  expect(detected.dateOrder).toBeNull();
  expect(detected.dateOrderAmbiguous).toBe(true);
  expect(detected.ambiguousDateSample).toBe("01/12/26");
  expect(formatEntryDate(parseDateInOrder("01/12/26", "DMY")!)).toBe("1 Dec 2026");
  expect(formatEntryDate(parseDateInOrder("01/12/26", "MDY")!)).toBe("12 Jan 2026");
});

test("Windows-1252 encoding and headerless tab-separated file are detected", () => {
  const raw = new Uint8Array(Buffer.from("12.31.2025\t-12.50\tCaf\xe9\n12.30.2025\t-5.00\tShop", "latin1"));
  const detected = detectCsv(raw, "legacy.tsv", 2);
  expect(detected.encoding).toBe("windows-1252");
  expect(detected.delimiter).toBe("\t");
  expect(detected.headerRow).toBe(0);
});

test("non-boolean status column is not mistakenly mapped to cleared", () => {
  const csv = "Date,Description,Amount,Status\n2026-12-05,Cafe,-12.50,Posted\n";
  const detected = detectCsv(utf8(csv), "bank.csv", 2);
  expect(detected.columns.cleared).toBeUndefined();
});

test("a statement with title lines above the header and a total below it is read from the header", () => {
  const text = "Statement of account,,,,,\nPeriod,1 Dec 2026 to 31 Dec 2026,,,,\nDate,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance\n"
    + '01/12/26,SHOP,1,"1,250.50",,0.00\n15/12/26,SALARY,2,,"1,40,000.00",0.00\nTotal,,,"1,250.50","1,40,000.00",\n';
  expect(detectCsv(new TextEncoder().encode(text), "statement.csv", 2)).toMatchObject({
    headerRow: 3, dateOrder: "DMY", decimal: ".", grouping: ",", columns: { date: 0, payee: 1, amountMode: "split", out: 3, in: 4 },
  });
});

test("unfamiliar column names are found above the first date, and a file without names has none", () => {
  const read = (text: string) => detectCsv(new TextEncoder().encode(text), "x.csv", 2).headerRow;
  expect(read("Dag,Wat,Hoeveel\n2026-12-01,Shop,5\n")).toBe(1);
  expect(read("2026-12-01,Shop,5\n2026-12-02,Shop,6\n")).toBe(0);
});

test("cells padded with thousands of characters are read at once", () => {
  const pad = " ".repeat(80_000);
  for (const cell of ["1" + pad + "x", "1" + pad + "10:0", "(".repeat(80_000), pad + "5" + pad]) {
    for (const lines of [["Date,Payee,Amount", `${cell},${cell},${cell}`, "2026-12-13,Cafe,-3.10"], [`${cell},${cell}`, "13/12/2026,-3.10"]]) {
      const started = performance.now();
      detectCsv(utf8(lines.join("\n")), "a.csv", 2);
      expect(performance.now() - started).toBeLessThan(500);
    }
  }
});
