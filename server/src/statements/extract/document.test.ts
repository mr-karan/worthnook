import { expect, test } from "vitest";

import { AMEX_AUGUST, amexPdf, HDFC_SEPTEMBER, hdfcCsv, hdfcPdf, hdfcXlsx } from "../fixtures/synthetic.ts";
import { MAX_SCANNED_PAGES, MAX_STATEMENT_BYTES, readDocument, type StatementDocument } from "./document.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

function lines(document: StatementDocument) {
  if (document.kind !== "lines") throw new Error(`expected lines, got ${document.kind}`);
  return document.lines;
}

test("a statement PDF reads as its printed lines, with columns kept apart", async () => {
  const text = lines(await readDocument({ name: "statement.pdf", bytes: hdfcPdf(HDFC_SEPTEMBER) }, undefined)).map((line) => line.text);
  expect(text).toContain("Account No : XXXXXXXX4821");
  expect(text).toContain("05/09/26   POS 416021XXXXXX1234 AMAZON PAY IN   0000000000000000   05/09/26   2,999.00   1,73,316.50");
  expect(text).toContain("53,000.00   7 rows   1 rows   1,27,638.50");
});

test("a CR printed under a right-aligned amount rejoins that amount's line", async () => {
  const text = lines(await readDocument({ name: "amex.pdf", bytes: amexPdf(AMEX_AUGUST) }, undefined)).map((line) => line.text);
  expect(text).toContain("August 07   PAYMENT RECEIVED. THANK YOU   10,000.00 CR");
  expect(text).toContain("Card Number XXXX-XXXXXX-91004");
  expect(text).toContain("July 31   Razorpay*SHOPKART Mumbai   1,217.83 CR");
  expect(text).toContain("August 2   Razorpay*SHOPKART Mumbai   2,499.00");
  expect(text).toContain("August 8   Razorpay*SHOPKART Mumbai   1,308.17 CR");
  expect(text).not.toContain("CR");
});

test("a CSV and an XLSX read as raw rows with their cells, preamble and all", async () => {
  const csv = lines(await readDocument({ name: "s.csv", bytes: bytes(`Statement of account\r\n${hdfcCsv(HDFC_SEPTEMBER)}`) }, undefined));
  expect(csv[0]).toEqual({ text: "Statement of account", cells: ["Statement of account"] });
  expect(csv[2]?.cells).toEqual(["01/09/26", "UPI-SWIGGY LIMITED-swiggy@icici-ICIC0DC0099-624512345678-UPI", "0000624512345678", "01/09/26", "450.00", "", "52,550.00"]);
  const xlsx = lines(await readDocument({ name: "s.xlsx", bytes: hdfcXlsx(HDFC_SEPTEMBER) }, undefined));
  expect(xlsx[1]?.cells).toEqual(["01/09/26", "UPI-SWIGGY LIMITED-swiggy@icici-ICIC0DC0099-624512345678-UPI", "0000624512345678", "01/09/26", "450", "", "52550"]);
});

test("a protected PDF needs its password and refuses a wrong one", async () => {
  const file = { name: "statement.pdf", bytes: hdfcPdf(HDFC_SEPTEMBER, { password: "SYNTH0101" }) };
  await expect(readDocument(file, undefined)).rejects.toMatchObject({ status: 422, code: "password_required" });
  await expect(readDocument(file, "wrong")).rejects.toMatchObject({ status: 422, code: "password_incorrect" });
  expect(lines(await readDocument(file, "SYNTH0101"))[0]?.text).toBe("HDFC BANK Ltd.");
});

test("a PDF with no text layer becomes page images, with the page count capped", async () => {
  const scan = await readDocument({ name: "scan.pdf", bytes: hdfcPdf(HDFC_SEPTEMBER, { scanned: true }) }, undefined);
  expect(scan.kind).toBe("pages");
  if (scan.kind !== "pages") return;
  expect(scan.pngBase64).toHaveLength(1);
  expect(Buffer.from(scan.pngBase64[0]!, "base64").subarray(1, 4).toString()).toBe("PNG");
  const long = { ...HDFC_SEPTEMBER, lines: Array.from({ length: MAX_SCANNED_PAGES * 30 + 1 }, () => HDFC_SEPTEMBER.lines[0]!) };
  await expect(readDocument({ name: "long.pdf", bytes: hdfcPdf(long, { scanned: true }) }, undefined)).rejects.toMatchObject({ status: 413, code: "statement_too_long" });
});

test("the file kind comes from the bytes, and anything else is refused loudly", async () => {
  await expect(readDocument({ name: "statement.csv", bytes: hdfcPdf(HDFC_SEPTEMBER) }, undefined)).resolves.toMatchObject({ kind: "lines" });
  await expect(readDocument({ name: "statement.png", bytes: bytes("Date,Amount") }, undefined)).rejects.toMatchObject({ status: 415, code: "unsupported_file_type" });
  await expect(readDocument({ name: "old.xls", bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1]) }, undefined)).rejects.toMatchObject({ status: 415, code: "unsupported_file_type" });
  await expect(readDocument({ name: "broken.pdf", bytes: bytes("%PDF-1.4 not really") }, undefined)).rejects.toMatchObject({ status: 422, code: "unreadable_file" });
  await expect(readDocument({ name: "empty.csv", bytes: new Uint8Array() }, undefined)).rejects.toMatchObject({ status: 422, code: "empty_file" });
  await expect(readDocument({ name: "big.csv", bytes: new Uint8Array(MAX_STATEMENT_BYTES + 1).fill(65) }, undefined)).rejects.toMatchObject({ status: 413, code: "file_too_large" });
});
