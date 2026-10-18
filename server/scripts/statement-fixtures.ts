import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { deflateSync } from "node:zlib";

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { renderPageAsImage } from "unpdf";

import { hdfcCsv, hdfcPdf, hdfcXlsx, type SyntheticLine, type SyntheticStatement } from "../src/statements/fixtures/synthetic.ts";

// Synthetic HDFC statement. Five rows match seeded dev ledger rows, so a run shows them as already held.
const { values } = parseArgs({ options: { out: { type: "string" }, password: { type: "string" } } });
if (!values.out) throw new Error("Usage: bun run statement:fixtures -- --out <dir> [--password <pdf password>]");

const rows: Omit<SyntheticLine, "balance">[] = [
  { date: "01/10/26", narration: "NEFT CR-HSBC0400002-MERIDIAN SOFTWARE INDIA-SALARY OCT 2026", reference: "HSBCN26274000123", withdrawal: "", deposit: "1,00,280.00" },
  { date: "01/10/26", narration: "IMPS-627412300001-SURESH RAO-ICIC0000104-XXXXXXX5521-RENT OCT", reference: "0000627412300001", withdrawal: "35,280.00", deposit: "" },
  { date: "02/10/26", narration: "UPI-ZOMATO LIMITED-zomato@hdfcbank-HDFC0000499-627512300002-UPI", reference: "0000627512300002", withdrawal: "454.00", deposit: "" },
  { date: "03/10/26", narration: "UPI-BLINK COMMERCE PVT LTD-blinkit@hdfcbank-HDFC0000001-627612300003-UPI", reference: "0000627612300003", withdrawal: "1,804.00", deposit: "" },
  { date: "04/10/26", narration: "UPI-CRED CLUB-cred.club@axisb-UTIB0000114-627712300004-CREDIT CARD BILL", reference: "0000627712300004", withdrawal: "22,563.00", deposit: "" },
  { date: "07/10/26", narration: "UPI-SWIGGY LIMITED-swiggy@icici-ICIC0DC0099-628012300005-UPI", reference: "0000628012300005", withdrawal: "389.00", deposit: "" },
  { date: "08/10/26", narration: "POS 416021XXXXXX4821 AMAZON PAY IN", reference: "0000000000000000", withdrawal: "1,299.00", deposit: "" },
  { date: "09/10/26", narration: "ATW-416021XXXXXX4821-S1ANBL07-BENGALURU", reference: "0000000000006612", withdrawal: "3,000.00", deposit: "" },
  { date: "10/10/26", narration: "UPI-UBER INDIA SYSTEMS PVT-uber@axisbank-UTIB0000000-628312300006-UPI", reference: "0000628312300006", withdrawal: "276.50", deposit: "" },
  { date: "11/10/26", narration: "IMPS-628412300007-LAKSHMI DEVI-SBIN0001234-XXXXXXX2290-MAID OCT", reference: "0000628412300007", withdrawal: "4,000.00", deposit: "" },
  { date: "12/10/26", narration: "UPI-TATA STARBUCKS PVT LTD-starbucks@ybl-YESB0YBLUPI-628512300008-UPI", reference: "0000628512300008", withdrawal: "640.00", deposit: "" },
  { date: "13/10/26", narration: "ACH D- TP ACH HDFC MUTUAL FUND-SIP OCT 0000817263", reference: "0000000000817263", withdrawal: "5,000.00", deposit: "" },
  { date: "14/10/26", narration: "UPI-AMAZON SELLER SERVICES-amazonrefund@apl-UTIB0000000-628712300009-REFUND", reference: "0000628712300009", withdrawal: "", deposit: "499.00" },
  { date: "15/10/26", narration: "UPI-CRED CLUB-cred.club@axisb-UTIB0000114-628812300010-CREDIT CARD BILL", reference: "0000628812300010", withdrawal: "8,500.00", deposit: "" },
];

function paise(text: string): number {
  return text === "" ? 0 : Math.round(Number(text.replace(/,/g, "")) * 100);
}

function rupees(paiseValue: number): string {
  const whole = Math.floor(paiseValue / 100);
  const fraction = String(paiseValue % 100).padStart(2, "0");
  const digits = String(whole);
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest ? `${rest},` : ""}${last3}.${fraction}`;
}

const opening = 2_10_000_00;
let balance = opening;
const lines: SyntheticLine[] = rows.map((row) => {
  balance += paise(row.deposit) - paise(row.withdrawal);
  return { ...row, balance: rupees(balance) };
});
const statement: SyntheticStatement = {
  accountTail: "4821", from: "01/10/2026", to: "15/10/2026", opening: rupees(opening), closing: rupees(balance), lines,
};

mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, "hdfc-october.csv"), hdfcCsv(statement));
writeFileSync(join(values.out, "hdfc-october.xlsx"), hdfcXlsx(statement));
writeFileSync(join(values.out, "hdfc-october.pdf"), hdfcPdf(statement));
writeFileSync(join(values.out, "hdfc-october-scanned.pdf"), await scannedCopy(hdfcPdf(statement)));
if (values.password) writeFileSync(join(values.out, "hdfc-october-protected.pdf"), hdfcPdf(statement, { password: values.password }));
console.log(`Wrote ${lines.length} rows, opening ${statement.opening}, closing ${statement.closing}, to ${values.out}`);

async function scannedCopy(pdf: Uint8Array): Promise<Uint8Array> {
  const image = await loadImage(Buffer.from(await renderPageAsImage(pdf, 1, { canvasImport: () => import("@napi-rs/canvas"), scale: 2 })));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const rgba = context.getImageData(0, 0, image.width, image.height).data;
  const rgb = Buffer.alloc(image.width * image.height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i]!;
    rgb[j + 1] = rgba[i + 1]!;
    rgb[j + 2] = rgba[i + 2]!;
  }
  const pixels = deflateSync(rgb);
  const content = Buffer.from("q 700 0 0 842 0 0 cm /Scan Do Q");
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 700 842] /Contents 4 0 R /Resources << /XObject << /Scan 5 0 R >> >> >>"),
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from("\nendstream")]),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n`), pixels, Buffer.from("\nendstream")]),
  ];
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
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(parts));
}
