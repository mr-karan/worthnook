import { createHash } from "node:crypto";

// Every name, number and reference here is invented; never add a real statement.

export interface SyntheticLine {
  /** As HDFC prints it: dd/mm/yy. */
  date: string;
  narration: string;
  reference: string;
  withdrawal: string;
  deposit: string;
  balance: string;
}

export interface SyntheticStatement {
  accountTail: string;
  from: string;
  to: string;
  opening: string;
  closing: string;
  lines: SyntheticLine[];
}

export const HDFC_SEPTEMBER: SyntheticStatement = {
  accountTail: "4821",
  from: "01/09/2026",
  to: "30/09/2026",
  opening: "53,000.00",
  closing: "1,27,638.50",
  lines: [
    { date: "01/09/26", narration: "UPI-SWIGGY LIMITED-swiggy@icici-ICIC0DC0099-624512345678-UPI", reference: "0000624512345678", withdrawal: "450.00", deposit: "", balance: "52,550.00" },
    { date: "02/09/26", narration: "NEFT CR-CITI0000001-ACME TECHNOLOGIES PVT LTD-SALARY SEP 2026", reference: "CITIN26245123456", withdrawal: "", deposit: "1,25,000.00", balance: "1,77,550.00" },
    { date: "03/09/26", narration: "UPI-BLINK COMMERCE PVT LTD-blinkit@hdfcbank-HDFC0000001-624612345679-UPI", reference: "0000624612345679", withdrawal: "1,234.50", deposit: "", balance: "1,76,315.50" },
    { date: "05/09/26", narration: "POS 416021XXXXXX1234 AMAZON PAY IN", reference: "0000000000000000", withdrawal: "2,999.00", deposit: "", balance: "1,73,316.50" },
    { date: "07/09/26", narration: "UPI-CRED CLUB-cred.club@axisb-UTIB0000114-624712345680-CREDIT CARD BILL", reference: "0000624712345680", withdrawal: "15,000.00", deposit: "", balance: "1,58,316.50" },
    { date: "10/09/26", narration: "ATW-416021XXXXXX1234-S1ANMU01-MUMBAI", reference: "0000000000004512", withdrawal: "5,000.00", deposit: "", balance: "1,53,316.50" },
    { date: "12/09/26", narration: "UPI-ZOMATO LIMITED-zomato@hdfcbank-HDFC0000001-624912345681-UPI", reference: "0000624912345681", withdrawal: "678.00", deposit: "", balance: "1,52,638.50" },
    { date: "15/09/26", narration: "IMPS-625812345682-RAVI KUMAR-SBIN0001234-XXXXXXX1234-RENT SEP", reference: "0000625812345682", withdrawal: "25,000.00", deposit: "", balance: "1,27,638.50" },
  ],
};

function csvField(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The shape of HDFC's NetBanking "Delimited" download. */
export function hdfcCsv(statement: SyntheticStatement): string {
  const header = ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];
  const rows = statement.lines.map((line) => [line.date, line.narration, line.reference, line.date, line.withdrawal, line.deposit, line.balance]);
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

const PDF_PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");

function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out[n] = data[n]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
}

function md5(...parts: Uint8Array[]): Buffer {
  const hash = createHash("md5");
  for (const part of parts) hash.update(part);
  return hash.digest();
}

function padded(password: string): Buffer {
  return Buffer.concat([Buffer.from(password, "latin1"), PDF_PAD]).subarray(0, 32);
}

/** The PDF standard security handler, revision 2 (40-bit RC4). */
function encryption(password: string, id: Buffer) {
  const permissions = -44;
  const owner = rc4(md5(padded(`${password}-owner`)).subarray(0, 5), padded(password));
  const p = Buffer.alloc(4);
  p.writeInt32LE(permissions);
  const key = md5(padded(password), owner, p, id).subarray(0, 5);
  const user = rc4(key, PDF_PAD);
  return {
    dictionary: `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString("hex")}> /U <${user.toString("hex")}> /P ${permissions} >>`,
    stream: (objectNumber: number, data: Buffer) => {
      const suffix = Buffer.from([objectNumber & 255, (objectNumber >> 8) & 255, (objectNumber >> 16) & 255, 0, 0]);
      return rc4(md5(key, suffix).subarray(0, 10), data);
    },
  };
}

function pdfText(value: string): string {
  return value.replace(/[\\()]/g, (ch) => `\\${ch}`);
}

const COLUMNS = { date: 36, narration: 84, reference: 300, valueDate: 386, withdrawal: 436, deposit: 506, balance: 580 };
const NARRATION_WIDTH = 42;
const ROWS_PER_PAGE = 30;

function statementPage(statement: SyntheticStatement, lines: SyntheticLine[], first: boolean, last: boolean): string {
  const ops: string[] = [];
  let y = 800;
  const text = (x: number, value: string, size = 8) => ops.push(`BT /F1 ${size} Tf ${x} ${y} Td (${pdfText(value)}) Tj ET`);
  if (first) {
    text(36, "HDFC BANK Ltd.", 12); y -= 16;
    text(36, "Statement of account"); y -= 12;
    text(36, `Account No : XXXXXXXX${statement.accountTail}`); y -= 12;
    text(36, `Statement From : ${statement.from} To : ${statement.to}`); y -= 20;
  }
  for (const [column, label] of [["date", "Date"], ["narration", "Narration"], ["reference", "Chq./Ref.No."], ["valueDate", "Value Dt"], ["withdrawal", "Withdrawal Amt."], ["deposit", "Deposit Amt."], ["balance", "Closing Balance"]] as const) {
    text(COLUMNS[column], label);
  }
  y -= 14;
  for (const line of lines) {
    text(COLUMNS.date, line.date);
    text(COLUMNS.narration, line.narration.slice(0, NARRATION_WIDTH));
    text(COLUMNS.reference, line.reference);
    text(COLUMNS.valueDate, line.date);
    if (line.withdrawal) text(COLUMNS.withdrawal, line.withdrawal);
    if (line.deposit) text(COLUMNS.deposit, line.deposit);
    text(COLUMNS.balance, line.balance);
    y -= 11;
    if (line.narration.length > NARRATION_WIDTH) {
      text(COLUMNS.narration, line.narration.slice(NARRATION_WIDTH));
      y -= 11;
    }
  }
  if (!last) return ops.join("\n");
  y -= 14;
  text(36, "STATEMENT SUMMARY :-"); y -= 12;
  text(36, "Opening Balance"); text(160, "Debits"); text(260, "Credits"); text(360, "Closing Bal"); y -= 11;
  const debits = statement.lines.filter((line) => line.withdrawal).length;
  const credits = statement.lines.length - debits;
  text(36, statement.opening); text(160, `${debits} rows`); text(260, `${credits} rows`); text(360, statement.closing);
  return ops.join("\n");
}

/** Grey bars where the rows would be: a page with marks but no text layer, as a scan has. */
function scannedPage(lines: SyntheticLine[]): string {
  return ["0.6 g", ...lines.map((_, index) => `36 ${780 - index * 14} 600 8 re f`)].join("\n");
}

/** A PDF of one content stream per page, in Helvetica, encrypted when `crypt` is given. */
function pdfFile(pages: string[], id: Buffer, crypt: ReturnType<typeof encryption> | null): Uint8Array {
  // Objects: 1 catalog, 2 pages, 3 font, then a page and its content per page.
  const pageObject = (index: number) => 4 + index * 2;
  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from(`<< /Type /Pages /Kids [${pages.map((_, index) => `${pageObject(index)} 0 R`).join(" ")}] /Count ${pages.length} >>`),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"),
  ];
  pages.forEach((page, index) => {
    const content = Buffer.from(page, "latin1");
    const contentObject = pageObject(index) + 1;
    const stream = crypt ? crypt.stream(contentObject, content) : content;
    objects.push(
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 700 842] /Contents ${contentObject} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`),
      Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from("\nendstream")]),
    );
  });
  if (crypt) objects.push(Buffer.from(crypt.dictionary));
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let length = parts[0]!.length;
  objects.forEach((body, index) => {
    offsets.push(length);
    const object = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    parts.push(object);
    length += object.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)].join("");
  const encrypt = crypt ? ` /Encrypt ${objects.length} 0 R` : "";
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>]${encrypt} >>\nstartxref\n${length}\n%%EOF\n`;
  parts.push(Buffer.from(xref + trailer));
  return new Uint8Array(Buffer.concat(parts));
}

/** An HDFC-style statement PDF, optionally protected by `password`, or `scanned` with no text layer. */
export function hdfcPdf(statement: SyntheticStatement, options: { password?: string; scanned?: boolean } = {}): Uint8Array {
  const id = md5(Buffer.from(`synthetic-${statement.from}-${statement.accountTail}`));
  const crypt = options.password ? encryption(options.password, id) : null;
  const pages: SyntheticLine[][] = [];
  for (let start = 0; start < statement.lines.length; start += ROWS_PER_PAGE) pages.push(statement.lines.slice(start, start + ROWS_PER_PAGE));
  const contents = pages.map((lines, index) => options.scanned ? scannedPage(lines) : statementPage(statement, lines, index === 0, index === pages.length - 1));
  return pdfFile(contents, id, crypt);
}

export interface SyntheticCardLine {
  /** As Amex prints it: month first, no year. */
  date: string;
  description: string;
  amount: string;
  credit: boolean;
  /** Text Amex prints under the description, on the CR's own line. */
  note?: string;
}

export const AMEX_AUGUST: SyntheticCardLine[] = [
  { date: "August 07", description: "PAYMENT RECEIVED. THANK YOU", amount: "10,000.00", credit: true, note: "Card Number XXXX-XXXXXX-91004" },
  { date: "July 31", description: "Razorpay*SHOPKART Mumbai", amount: "1,217.83", credit: true },
  { date: "August 2", description: "Razorpay*SHOPKART Mumbai", amount: "2,499.00", credit: false },
  { date: "August 8", description: "Razorpay*SHOPKART Mumbai", amount: "1,308.17", credit: true },
];

// Helvetica advance widths per 1000 units, for the characters right-aligned below.
const HELVETICA_WIDTHS: Readonly<Record<string, number>> = { ",": 278, ".": 278, C: 722, R: 722 };

function helveticaWidth(text: string, size: number): number {
  return [...text].reduce((sum, ch) => sum + (HELVETICA_WIDTHS[ch] ?? 556), 0) * size / 1000;
}

/** An Amex India card statement PDF: a credit's CR sits under its right-aligned amount, a line below the row. */
export function amexPdf(lines: SyntheticCardLine[]): Uint8Array {
  const ops: string[] = [];
  const size = 8;
  const amountRight = 560;
  const text = (x: number, y: number, value: string) => ops.push(`BT /F1 ${size} Tf ${x.toFixed(2)} ${y} Td (${pdfText(value)}) Tj ET`);
  let y = 800;
  text(36, y, "American Express Platinum Reserve Credit Card"); y -= 14;
  text(36, y, "Statement Period From July 26 to August 25, 2026"); y -= 20;
  text(36, y, "Date"); text(100, y, "Transaction Details"); text(amountRight - helveticaWidth("Amount Rs", size), y, "Amount Rs"); y -= 16;
  for (const line of lines) {
    text(36, y, line.date);
    text(100, y, line.description);
    text(amountRight - helveticaWidth(line.amount, size), y, line.amount);
    if (line.note) text(100, y - 11.5, line.note);
    if (line.credit) text(amountRight - helveticaWidth("CR", size), y - 11.5, "CR");
    y -= 27;
  }
  return pdfFile([ops.join("\n")], md5(Buffer.from("synthetic-amex")), null);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of stored (uncompressed) entries: all an XLSX reader needs. */
function storedZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf-8");
    const fileName = Buffer.from(name, "utf-8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(fileName.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, fileName, data);
    centrals.push(central, fileName);
    offset += local.length + fileName.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function xml(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
}

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** One sheet of text cells; a cell of only digits, commas and a point is a number. */
function xlsxFromTable(table: string[][]): Uint8Array {
  const rows = table.map((cells, r) => `<row r="${r + 1}">${cells.map((cell, c) => {
    const ref = `${columnName(c)}${r + 1}`;
    if (cell === "") return "";
    const number = cell.replace(/,/g, "");
    return /^\d+(\.\d+)?$/.test(number) && /[.,]/.test(cell)
      ? `<c r="${ref}"><v>${Number(number)}</v></c>`
      : `<c r="${ref}" t="inlineStr"><is><t>${xml(cell)}</t></is></c>`;
  }).join("")}</row>`).join("");
  return new Uint8Array(storedZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Statement" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
  }));
}

/** The CSV's table, as a bank's XLSX export lays it out. */
export function hdfcXlsx(statement: SyntheticStatement): Uint8Array {
  const header = ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];
  return xlsxFromTable([header, ...statement.lines.map((line) => [line.date, line.narration, line.reference, line.date, line.withdrawal, line.deposit, line.balance])]);
}
