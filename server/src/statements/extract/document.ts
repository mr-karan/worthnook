import { readSheet } from "read-excel-file/node";
import { getDocumentProxy, renderPageAsImage } from "unpdf";

import { DomainError } from "../../errors.ts";
import { formatYmdUtc } from "../../time.ts";
import { parseCsv } from "./csv.ts";
import type { SourceLine } from "./types.ts";

export const MAX_STATEMENT_BYTES = 10 * 1024 * 1024;
const MAX_PDF_PAGES = 200;
/** A scan is read one page per model call, so its page count is capped hard. */
export const MAX_SCANNED_PAGES = 10;
// Fewer printed characters than this per page means no usable text layer.
const MIN_TEXT_CHARS_PER_PAGE = 40;
const SCAN_RENDER_WIDTH = 1600;

export interface StatementFile {
  name: string;
  bytes: Uint8Array;
}

/** No bank layout lives here: the model structures the rows and grounding checks them against these lines. */
export type StatementDocument =
  | { kind: "lines"; lines: SourceLine[] }
  | { kind: "pages"; pngBase64: string[] };

type FileKind = "csv" | "xlsx" | "pdf";

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

/** Read from the bytes, so a renamed file is read as what it is; the name only separates CSV from other text. */
function fileKind(file: StatementFile): FileKind {
  if (startsWith(file.bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
  if (startsWith(file.bytes, [0x50, 0x4b, 0x03, 0x04])) return "xlsx";
  if (startsWith(file.bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
    throw new DomainError("This is an old Excel .xls file. Save it as .xlsx or CSV, then upload it again.", 415, "unsupported_file_type");
  }
  if (/\.(csv|txt)$/i.test(file.name) && !file.bytes.includes(0)) return "csv";
  throw new DomainError("Upload a PDF, CSV or XLSX statement.", 415, "unsupported_file_type");
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return formatYmdUtc(value);
  return String(value).trim();
}

function tableLines(table: string[][]): SourceLine[] {
  return table.map((cells) => ({ text: cells.filter((cell) => cell !== "").join(" | "), cells }));
}

async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  try {
    // Numbers stay the text the cell stores, so no float ever reaches a money figure.
    const rows = await readSheet(Buffer.from(bytes), { parseNumber: (text: string) => text });
    return rows.map((row) => row.map(cellText));
  } catch {
    throw new DomainError("The server cannot read this XLSX file.", 422, "unreadable_file");
  }
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
}

/** Where pdf.js placed an item: the translation part of its transform. */
function origin(item: TextItem): { x: number; y: number } {
  const [, , , , x = 0, y = 0] = item.transform;
  return { x, y };
}

/** Where pdf.js ends an item: right-aligned columns share this edge. */
function rightEdge(item: TextItem): number {
  return origin(item).x + item.width;
}

const SIGN_MARKER = /^(cr|dr)\.?$/i;
// Amex prints a refund's CR about 11.5pt under its amount; a gap past this is another line's text.
const MARKER_DROP = 14;

// An unsigned amount with a fraction or digit grouping, so a bare card or reference number never counts.
const AMOUNT = /^\d[\d,]*\.\d+$|^\d{1,3}(?:,\d{2,3})+$/;

function isMoney(item: TextItem): boolean {
  return AMOUNT.test(item.str.trim());
}

/** A lone Dr or Cr printed under a right-aligned amount, as Amex does, rejoins that amount, so the line says what the bank printed. */
function attachSignMarkers(rows: { y: number; items: TextItem[] }[]): void {
  for (const row of rows) {
    if (row.items.some(isMoney)) continue;
    for (const marker of row.items.filter((item) => SIGN_MARKER.test(item.str.trim()))) {
      const above = rows
        .filter((candidate) => candidate.y > row.y && candidate.y - row.y <= MARKER_DROP)
        .sort((a, b) => a.y - b.y)[0];
      const amount = above?.items.find((item) => isMoney(item) && Math.abs(rightEdge(item) - rightEdge(marker)) < 1.5);
      if (!above || !amount) continue;
      above.items[above.items.indexOf(amount)] = { ...amount, str: `${amount.str.trim()} ${marker.str.trim()}` };
      row.items = row.items.filter((item) => item !== marker);
    }
  }
}

function pageLines(items: TextItem[]): string[] {
  const rows: { y: number; items: TextItem[] }[] = [];
  for (const item of items) {
    if (item.str.trim() === "") continue;
    const { y } = origin(item);
    const row = rows.find((candidate) => Math.abs(candidate.y - y) < 2.5);
    if (row) row.items.push(item);
    else rows.push({ y, items: [item] });
  }
  attachSignMarkers(rows);
  return rows.filter((row) => row.items.length > 0).sort((a, b) => b.y - a.y).map((row) => {
    const sorted = row.items.sort((a, b) => origin(a).x - origin(b).x);
    let line = "";
    let end = Number.NEGATIVE_INFINITY;
    for (const item of sorted) {
      const { x } = origin(item);
      if (line !== "") line += x - end > 8 ? "   " : x - end > 1 ? " " : "";
      line += item.str.trim();
      end = x + item.width;
    }
    return line;
  });
}

function passwordError(error: unknown): DomainError | null {
  if (!(error instanceof Error) || error.name !== "PasswordException") return null;
  // pdf.js: 1 is NEED_PASSWORD, 2 is INCORRECT_PASSWORD.
  return "code" in error && error.code === 2
    ? new DomainError("The password does not open this PDF.", 422, "password_incorrect")
    : new DomainError("This PDF is protected. Enter its password.", 422, "password_required");
}

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

async function renderPages(pdf: PdfDocument): Promise<string[]> {
  if (pdf.numPages > MAX_SCANNED_PAGES) {
    throw new DomainError(`This PDF has no text layer. A scanned statement can have at most ${MAX_SCANNED_PAGES} pages.`, 413, "statement_too_long");
  }
  const images: string[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const scale = SCAN_RENDER_WIDTH / page.getViewport({ scale: 1 }).width;
    const png = await renderPageAsImage(pdf, number, { canvasImport: () => import("@napi-rs/canvas"), scale });
    images.push(Buffer.from(png).toString("base64"));
  }
  return images;
}

async function readPdf(bytes: Uint8Array, password: string | undefined): Promise<StatementDocument> {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), { password });
  } catch (error) {
    throw passwordError(error) ?? new DomainError("The server cannot read this PDF.", 422, "unreadable_file");
  }
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new DomainError(`A statement PDF can have at most ${MAX_PDF_PAGES} pages.`, 413, "statement_too_long");
    }
    const lines: string[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      lines.push(...pageLines(content.items.flatMap((item) => ("str" in item ? [item] : []))));
    }
    const printed = lines.join("").replace(/\s/g, "").length;
    if (printed < MIN_TEXT_CHARS_PER_PAGE * pdf.numPages) return { kind: "pages", pngBase64: await renderPages(pdf) };
    return { kind: "lines", lines: lines.map((text) => ({ text, cells: null })) };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function readDocument(file: StatementFile, password: string | undefined): Promise<StatementDocument> {
  if (file.bytes.length === 0) throw new DomainError("The file is empty.", 422, "empty_file");
  if (file.bytes.length > MAX_STATEMENT_BYTES) {
    throw new DomainError("A statement file can be at most 10 MB.", 413, "file_too_large");
  }
  switch (fileKind(file)) {
    case "csv":
      return { kind: "lines", lines: tableLines(parseCsv(new TextDecoder("utf-8").decode(file.bytes))) };
    case "xlsx":
      return { kind: "lines", lines: tableLines(await readXlsx(file.bytes)) };
    case "pdf":
      return readPdf(file.bytes, password);
  }
}
