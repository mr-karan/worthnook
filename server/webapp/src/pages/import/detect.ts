import type {
  CsvDateOrder,
  CsvDecimal,
  CsvDelimiter,
  CsvEncoding,
  CsvGrouping,
} from "./types";

const DELIMITERS: readonly CsvDelimiter[] = [",", ";", "\t", "|"];
const DECIMALS: readonly CsvDecimal[] = [".", ","];
const GROUPINGS: readonly CsvGrouping[] = ["", ",", ".", " ", "'", "\u00a0", "\u202f"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const CLEARED_VALUES = new Set(["", "0", "1", "y", "n", "yes", "no", "true", "false", "cleared", "uncleared", "reconciled"]);

const entryDateFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Formats YYYY-MM-DD as "5 Dec 2026" in UTC so the date never shifts with browser timezone. */
export function formatEntryDate(ymd: string): string {
  return entryDateFormatter.format(new Date(`${ymd}T00:00:00Z`));
}

export interface ParsedRecord {
  record: number;
  row: number;
  fields: string[];
}

const MAX_COLUMNS = 200;
const MAX_SCAN_RECORDS = 50_000;
const MAX_VALUE_CHARS = 64;
const MAX_NAME_CHARS = 200;

/** Quote-aware CSV record scanner matching the server's physical line numbering. */
export function scanRecords(text: string, delimiter: CsvDelimiter, maxRecords = MAX_SCAN_RECORDS): ParsedRecord[] {
  const out: ParsedRecord[] = [];
  let line = 1;
  let i = 0;
  let record = 0;
  while (i < text.length && out.length < maxRecords) {
    const row = line;
    const fields: string[] = [];
    for (;;) {
      let start = i;
      if (text[i] === '"') {
        start = ++i;
        while (i < text.length) {
          if (text[i] === '"') {
            if (text[i + 1] !== '"') break;
            i++;
          } else if (text[i] === "\n" || (text[i] === "\r" && text[i + 1] !== "\n")) line++;
          i++;
        }
        fields.push(text.slice(start, i).replaceAll('""', '"'));
        if (i < text.length) i++;
      } else {
        while (i < text.length && text[i] !== delimiter && text[i] !== "\r" && text[i] !== "\n") i++;
        fields.push(text.slice(start, i));
      }
      if (fields.length > MAX_COLUMNS) {
        while (i < text.length && text[i] !== "\r" && text[i] !== "\n") i++;
        if (text[i] === "\r") i++;
        if (text[i] === "\n") i++;
        line++;
        break;
      }
      if (text[i] === delimiter) { i++; continue; }
      while (i < text.length && text[i] !== "\r" && text[i] !== "\n") i++;
      if (text[i] === "\r") i++;
      if (text[i] === "\n") i++;
      line++;
      break;
    }
    record++;
    out.push({ record, row, fields });
  }
  return out;
}

export function decodeBytes(bytes: Uint8Array): { encoding: CsvEncoding; text: string } {
  try {
    return { encoding: "utf-8", text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { encoding: "windows-1252", text: new TextDecoder("windows-1252").decode(bytes) };
  }
}

function samplePrefix(text: string): string {
  if (text.length <= 65_536) return text;
  const cut = text.lastIndexOf("\n", 65_536);
  return cut > 0 ? text.slice(0, cut + 1) : text.slice(0, 65_536);
}

function trimTrailingEmpty(fields: string[], width: number): string[] {
  const copy = fields.slice();
  while (copy.length > width && !copy.at(-1)) copy.pop();
  return copy;
}

export function detectDelimiter(text: string): CsvDelimiter {
  const snippet = samplePrefix(text);
  let best: CsvDelimiter = ",";
  let bestScore = -1;
  for (const delimiter of DELIMITERS) {
    const rows = scanRecords(snippet, delimiter, 60)
      .filter(r => r.fields.some(f => f.trim() !== ""));
    if (rows.length === 0) continue;
    const counts = new Map<number, number>();
    for (const r of rows) {
      const len = r.fields.length;
      if (len >= 2) counts.set(len, (counts.get(len) ?? 0) + 1);
    }
    let modeWidth = 0;
    let modeCount = 0;
    for (const [width, count] of counts) {
      if (count > modeCount || (count === modeCount && width > modeWidth)) {
        modeWidth = width;
        modeCount = count;
      }
    }
    if (modeWidth < 2) continue;
    // Prefer delimiters that explain the most rows consistently with >= 2 columns.
    const ratio = modeCount / rows.length;
    const score = modeCount * 100 + ratio * 50 + Math.min(modeWidth, 12);
    if (score > bestScore) {
      bestScore = score;
      best = delimiter;
    }
  }
  return best;
}

function normalizeHeader(raw: string): string {
  return raw
    .replace(/^\ufeff/, "")
    .trim()
    .slice(0, MAX_NAME_CHARS)
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const KNOWN_HEADERS = new Set([
  "date", "txn date", "transaction date", "value date", "posting date", "posted date", "booking date", "trans date", "entry date", "datum", "fecha",
  "amount", "amt", "transaction amount", "txn amount", "net amount", "value", "betrag", "montant",
  "out", "outflow", "debit", "debit amount", "debit amt", "withdrawal", "withdrawal amt", "withdrawal amount", "withdrawals", "money out", "spent", "dr", "paid out", "expense", "charge",
  "in", "inflow", "credit", "credit amount", "credit amt", "deposit", "deposit amt", "deposit amount", "deposits", "money in", "received", "cr", "paid in", "income",
  "account", "account name", "acct", "bank account", "wallet", "card", "from account",
  "transfer", "transfer account", "to account", "counterparty account", "destination account", "other account",
  "payee", "merchant", "description", "narration", "particulars", "counterparty", "name", "vendor", "details", "transaction details", "beneficiary", "recipient", "title",
  "category", "cat", "category name", "envelope", "bucket", "subcategory", "category group",
  "note", "notes", "memo", "comment", "comments", "remarks", "reference", "ref",
  "cleared", "cleared status", "reconciled", "status", "balance", "closing balance", "running balance",
  "currency", "ccy", "curr", "currency code",
]);

/** Nothing for a cell longer than any date or amount, because the patterns below are slow on one padded with thousands of spaces. */
function shortValue(raw: string): string {
  const text = raw.trim();
  return text.length > MAX_VALUE_CHARS ? "" : text;
}

function looksLikeDate(raw: string): boolean {
  const text = shortValue(raw).replace(/[T ,]+\d{1,2}:\d{2}.*$/, "");
  if (!text) return false;
  if (/^\d{1,4}([-./])\d{1,2}\1\d{1,4}$/.test(text)) return true;
  if (/^\d{1,2}[-/. ][a-z]{3,9}[-/., ]+(?:\d{4}|\d{2})$/i.test(text)) return true;
  if (/^[a-z]{3,9}\.? \d{1,2},? \d{4}$/i.test(text)) return true;
  return false;
}

function looksLikeAmount(raw: string): boolean {
  const trimmed = shortValue(raw);
  if (!trimmed) return false;
  return /^[+-]?\s*\(?[^\d]*\d[\d,.\s'\u00a0\u202f]*\)?(?:\s*(?:dr|cr))?$/i.test(trimmed) && /\d/.test(trimmed);
}

/** The header is the row with the most familiar column names. Without any, it is the row just above the first date. */
export function detectHeaderRow(records: ParsedRecord[]): number {
  const rows = records.filter(r => r.fields.some(f => f.trim())).slice(0, 60);
  const isData = (r: ParsedRecord) => r.fields.some(looksLikeDate);
  let best: ParsedRecord | undefined, most = 1;
  for (const row of rows) {
    const known = isData(row) ? 0 : row.fields.filter(f => KNOWN_HEADERS.has(normalizeHeader(f))).length;
    if (known > most) { best = row; most = known; }
  }
  if (best) return best.record;
  const first = rows.findIndex(isData);
  if (first < 0) return 1;
  const above = rows[first - 1];
  return above && above.fields.filter(f => f.trim()).length >= 2 && !above.fields.some(looksLikeAmount) ? above.record : 0;
}

export interface DetectedColumns {
  date?: number;
  amountMode: "single" | "split";
  amount?: number;
  out?: number;
  in?: number;
  accountMode: "column" | "fixed";
  account?: number;
  fixedAccount: string;
  payee?: number;
  category?: number;
  categoryGroup?: number;
  note?: number;
  cleared?: number;
  currency?: number;
  transferAccount?: number;
}

export function defaultAccountName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, "").trim();
  return (stem || "Bank account").slice(0, 200);
}

function pickColumn(
  headers: string[],
  used: Set<number>,
  exact: readonly string[],
  predicate?: (header: string, index: number) => boolean,
): number | undefined {
  for (const name of exact) {
    const idx = headers.findIndex((h, i) => !used.has(i) && h === name);
    if (idx >= 0) {
      used.add(idx);
      return idx;
    }
  }
  if (predicate) {
    const idx = headers.findIndex((h, i) => !used.has(i) && predicate(h, i));
    if (idx >= 0) {
      used.add(idx);
      return idx;
    }
  }
  return undefined;
}

export function detectColumns(
  headerNames: string[],
  dataRows: string[][],
  fileName: string,
  hasHeader: boolean,
): DetectedColumns {
  const fixedAccount = defaultAccountName(fileName);
  if (!hasHeader) {
    return { amountMode: "single", accountMode: "fixed", fixedAccount };
  }
  const normalized = headerNames.map(normalizeHeader);
  const used = new Set<number>();

  const date = pickColumn(
    normalized,
    used,
    ["date", "transaction date", "txn date", "posted date", "posting date", "booking date", "trans date", "entry date", "value date", "datum", "fecha"],
    h => (h.endsWith(" date") || h.startsWith("date ")) && !h.includes("update"),
  );

  // Check for split debit/credit columns first (only adopt split when BOTH exist).
  const splitUsed = new Set(used);
  const outCandidate = pickColumn(
    normalized,
    splitUsed,
    ["out", "outflow", "debit", "debit amount", "debit amt", "withdrawal", "withdrawal amt", "withdrawal amount", "withdrawals", "money out", "spent", "dr", "paid out", "expense", "charge"],
  );
  const inCandidate = pickColumn(
    normalized,
    splitUsed,
    ["in", "inflow", "credit", "credit amount", "credit amt", "deposit", "deposit amt", "deposit amount", "deposits", "money in", "received", "cr", "paid in", "income"],
  );

  let amountMode: "single" | "split" = "single";
  let amount: number | undefined;
  let out: number | undefined;
  let into: number | undefined;
  if (outCandidate !== undefined && inCandidate !== undefined) {
    amountMode = "split";
    out = outCandidate;
    into = inCandidate;
    used.add(out);
    used.add(into);
  } else {
    amount = pickColumn(
      normalized,
      used,
      ["amount", "amt", "transaction amount", "txn amount", "net amount", "value", "betrag", "montant"],
      h => h.includes("amount") && !h.includes("balance"),
    );
  }

  const transferAccount = pickColumn(
    normalized,
    used,
    ["transfer account", "transfer", "to account", "counterparty account", "destination account", "other account"],
  );

  const account = pickColumn(
    normalized,
    used,
    ["account", "account name", "acct", "bank account", "wallet", "card", "from account"],
  );

  const payee = pickColumn(
    normalized,
    used,
    ["payee", "merchant", "narration", "description", "particulars", "counterparty", "name", "vendor", "details", "transaction details", "beneficiary", "recipient", "title"],
  );

  const category = pickColumn(
    normalized,
    used,
    ["category", "category name", "cat", "envelope", "bucket", "subcategory"],
  );
  const categoryGroup = category === undefined ? undefined : pickColumn(normalized, used, ["category group"]);

  const note = pickColumn(
    normalized,
    used,
    ["note", "notes", "memo", "comment", "comments", "remarks", "reference", "ref", "description"],
  );

  const sampleColumn = (index: number) => dataRows.slice(0, 50).map(r => (r[index] ?? "").trim()).filter(Boolean);

  const cleared = pickColumn(
    normalized,
    used,
    ["cleared", "cleared status", "reconciled", "status"],
    undefined,
  );
  let validCleared = cleared;
  if (validCleared !== undefined) {
    const vals = sampleColumn(validCleared);
    if (vals.length > 0 && !vals.every(v => CLEARED_VALUES.has(v.toLowerCase()))) {
      used.delete(validCleared);
      validCleared = undefined;
    }
  }

  const currency = pickColumn(
    normalized,
    used,
    ["currency", "ccy", "curr", "currency code"],
  );
  let validCurrency = currency;
  if (validCurrency !== undefined) {
    const vals = sampleColumn(validCurrency);
    if (vals.length > 0 && !vals.every(v => /^[A-Z]{3}$/.test(v))) {
      used.delete(validCurrency);
      validCurrency = undefined;
    }
  }

  return {
    date,
    amountMode,
    amount,
    out,
    in: into,
    accountMode: account !== undefined ? "column" : "fixed",
    account,
    fixedAccount,
    payee,
    category,
    categoryGroup,
    note,
    cleared: validCleared,
    currency: validCurrency,
    transferAccount,
  };
}

function isValidYmd(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function parseDateInOrder(value: string, order: CsvDateOrder): string | null {
  const trimmed = shortValue(value);
  if (!trimmed) return null;
  let text = trimmed.replace(/[T ,]+\d{1,2}:\d{2}.*$/, "");
  if (!text) return null;
  const named = /^(?<day>\d{1,2})[-/. ](?<month>[a-z]{3,9})[-/., ]+(?<year>\d{4}|\d{2})$/i.exec(text)
    ?? /^(?<month>[a-z]{3,9})\.? (?<day>\d{1,2}),? (?<year>\d{4})$/i.exec(text);
  if (named) {
    const { day, month, year } = named.groups!;
    const idx = MONTHS.findIndex(name => name.startsWith(month!.toLowerCase()));
    if (idx < 0) return null;
    text = [day, idx + 1, year].join("-");
    order = "DMY";
  }
  const parts = text.split(/[-./]/);
  const part = (key: string) => parts[order.indexOf(key)] ?? "";
  if (/^\d{1,4}([-./])\d{1,2}\1\d{1,4}$/.test(text) && part("D").length <= 2
      && (part("Y").length === 4 || (part("Y").length === 2 && order !== "YMD"))) {
    const ymd = [part("Y").padStart(4, "20"), part("M").padStart(2, "0"), part("D").padStart(2, "0")].join("-");
    if (isValidYmd(ymd)) return ymd;
  }
  return null;
}

function isNamedMonthDate(value: string): boolean {
  const text = shortValue(value).replace(/[T ,]+\d{1,2}:\d{2}.*$/, "");
  return /^(?:\d{1,2}[-/. ][a-z]{3,9}[-/., ]+(?:\d{4}|\d{2})|[a-z]{3,9}\.? \d{1,2},? \d{4})$/i.test(text);
}

export interface DateOrderDetection {
  dateOrder: CsvDateOrder | null;
  ambiguous: boolean;
  /** First ambiguous raw date string from the file, for showing both interpretations. */
  sampleRaw: string | null;
}

export function detectDateOrder(values: string[]): DateOrderDetection {
  const nonEmpty = values.map(v => v.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return { dateOrder: "YMD", ambiguous: false, sampleRaw: null };

  const numeric: string[] = [];
  let namedValid = 0;
  for (const raw of nonEmpty) {
    if (isNamedMonthDate(raw)) {
      if (parseDateInOrder(raw, "DMY")) namedValid++;
    } else {
      numeric.push(raw);
    }
  }
  if (numeric.length === 0) {
    return { dateOrder: namedValid > 0 ? "YMD" : null, ambiguous: false, sampleRaw: null };
  }

  const orders: CsvDateOrder[] = ["YMD", "DMY", "MDY"];
  const scores: Record<CsvDateOrder, number> = { YMD: 0, DMY: 0, MDY: 0 };
  let firstDifferentDmyMdy: string | null = null;
  let firstNumeric: string | null = null;
  for (const raw of numeric) {
    const y = parseDateInOrder(raw, "YMD");
    const d = parseDateInOrder(raw, "DMY");
    const m = parseDateInOrder(raw, "MDY");
    if (y) scores.YMD++;
    if (d) scores.DMY++;
    if (m) scores.MDY++;
    if (!firstNumeric && (y || d || m)) firstNumeric = raw;
    if (!firstDifferentDmyMdy && d && m && d !== m) firstDifferentDmyMdy = raw;
  }
  const best = Math.max(scores.YMD, scores.DMY, scores.MDY);
  if (best === 0) return { dateOrder: null, ambiguous: false, sampleRaw: numeric[0] ?? null };
  const winners = orders.filter(order => scores[order] === best);
  if (winners.length === 1) {
    return { dateOrder: winners[0]!, ambiguous: false, sampleRaw: firstNumeric };
  }
  if (winners.includes("DMY") && winners.includes("MDY")) {
    return { dateOrder: null, ambiguous: true, sampleRaw: firstDifferentDmyMdy ?? firstNumeric };
  }
  return { dateOrder: winners[0]!, ambiguous: false, sampleRaw: firstNumeric };
}

function stripAmountDecorations(raw: string): string | null {
  const trimmed = shortValue(raw);
  if (!trimmed) return null;
  // Strip outer parens, signs, currency codes/symbols and Dr/Cr markers, matching server's amountPattern.
  const match = /^\(?[+-]?\s*(?:[^\d\s+-]{1,4}|[A-Z]{3})?\s*[+-]?(\d[\d.,'\s\u00a0\u202f]*)(?:[^\d\s+-]{1,4}|[A-Z]{3})?\)?\s*(?:dr|cr)?$/i.exec(trimmed);
  return match?.[1]?.trim() ?? null;
}

function validAmountInFormat(number: string, decimal: CsvDecimal, grouping: CsvGrouping, minorDigits: number): boolean {
  const parts = number.split(decimal);
  if (parts.length > 2) return false;
  const [whole = "", fraction = ""] = parts;
  const groups = grouping ? whole.split(grouping) : [whole];
  const grouped = groups.join(",");
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})$/.test(grouped)) return false;
  if (grouping !== "," && whole.includes(",")) return false;
  if (parts.length === 2 && (!/^\d+$/.test(fraction) || fraction.length > minorDigits)) return false;
  return true;
}

export function detectNumberFormat(values: string[], minorDigits: number): { decimal: CsvDecimal; grouping: CsvGrouping } {
  const numbers = values.map(stripAmountDecorations).filter((v): v is string => !!v && /\d/.test(v));
  if (numbers.length === 0) return { decimal: ".", grouping: "" };

  let best: { decimal: CsvDecimal; grouping: CsvGrouping } = { decimal: ".", grouping: "" };
  let bestValid = -1;
  let bestScore = -Infinity;

  for (const decimal of DECIMALS) {
    for (const grouping of GROUPINGS) {
      if (decimal === grouping) continue;
      let valid = 0;
      let usesGrouping = false;
      let usesDecimal = false;
      for (const num of numbers) {
        if (validAmountInFormat(num, decimal, grouping, minorDigits)) {
          valid++;
          if (grouping && num.includes(grouping)) usesGrouping = true;
          if (num.includes(decimal)) usesDecimal = true;
        }
      }
      // Prefer highest valid count; on ties, prefer a grouping mark that actually appears in the file (or "" if none appears),
      // then prefer seeing decimal digits, then prefer standard dot decimal.
      const groupingBonus = grouping === "" ? 1 : (usesGrouping ? 3 : -2);
      const decimalBonus = usesDecimal ? 2 : 0;
      const standardBonus = decimal === "." ? 0.5 : 0;
      const score = groupingBonus + decimalBonus + standardBonus;
      if (valid > bestValid || (valid === bestValid && score > bestScore)) {
        bestValid = valid;
        bestScore = score;
        best = { decimal, grouping };
      }
    }
  }
  return best;
}

export interface DetectedCsv {
  encoding: CsvEncoding;
  delimiter: CsvDelimiter;
  headerRow: number;
  headers: { name: string; samples: string[] }[];
  columns: DetectedColumns;
  /** The file has YNAB's combined category column or its payee for a transfer. */
  fromYnab: boolean;
  dateOrder: CsvDateOrder | null;
  dateOrderAmbiguous: boolean;
  ambiguousDateSample: string | null;
  decimal: CsvDecimal;
  grouping: CsvGrouping;
}

type DetectedValues = Pick<DetectedCsv, "dateOrder" | "dateOrderAmbiguous" | "ambiguousDateSample" | "decimal" | "grouping">;

function detectValues(rows: string[][], columns: DetectedColumns, minorDigits: number): DetectedValues {
  const read = (index: number | undefined) => index === undefined ? [] : rows.map(row => row[index] ?? "");
  const { dateOrder, ambiguous, sampleRaw } = detectDateOrder(read(columns.date));
  const amounts = columns.amountMode === "single" ? read(columns.amount) : [...read(columns.out), ...read(columns.in)];
  return { dateOrder, dateOrderAmbiguous: ambiguous, ambiguousDateSample: sampleRaw, ...detectNumberFormat(amounts, minorDigits) };
}

/** Extract column headers, sample values, and detected format settings from raw CSV bytes. */
export function detectCsv(bytes: Uint8Array, fileName: string, minorDigits: number): DetectedCsv {
  const { encoding, text } = decodeBytes(bytes);
  const delimiter = detectDelimiter(text);
  const records = scanRecords(text, delimiter);
  const headerRow = detectHeaderRow(records);
  return analyzeRecords(encoding, delimiter, headerRow, records, fileName, minorDigits);
}

/** Detects the rest again after a person corrects the encoding, the separator, the header row or the columns. */
export function redetectFromSettings(
  bytes: Uint8Array,
  encoding: CsvEncoding,
  delimiter: CsvDelimiter,
  headerRow: number,
  fileName: string,
  minorDigits: number,
  columns?: DetectedColumns,
): DetectedCsv {
  const text = new TextDecoder(encoding).decode(bytes);
  return analyzeRecords(encoding, delimiter, headerRow, scanRecords(text, delimiter), fileName, minorDigits, columns);
}

function analyzeRecords(
  encoding: CsvEncoding,
  delimiter: CsvDelimiter,
  headerRow: number,
  records: ParsedRecord[],
  fileName: string,
  minorDigits: number,
  chosen?: DetectedColumns,
): DetectedCsv {
  let headerFields: string[] = [];
  const dataRows: string[][] = [];
  for (const r of records) {
    if (r.record < headerRow) continue;
    if (r.record === headerRow || (r.record === 1 && headerRow === 0)) {
      headerFields = headerRow > 0 ? r.fields : r.fields.map((_, i) => String(i + 1));
      if (r.record === headerRow) continue;
    }
    if (r.fields.every(f => !f.trim())) continue;
    dataRows.push(trimTrailingEmpty(r.fields, headerFields.length));
  }

  const headers = headerFields.map((raw, i) => ({
    name: raw.replace(/^\ufeff/, ""),
    samples: dataRows.slice(0, 5).map(row => row[i] ?? ""),
  }));

  const columns = chosen ?? detectColumns(
    headers.map(h => h.name),
    dataRows,
    fileName,
    headerRow > 0,
  );

  const values = detectValues(dataRows, columns, minorDigits);

  return {
    encoding,
    delimiter,
    headerRow,
    headers,
    columns,
    fromYnab: headerFields.some(h => normalizeHeader(h) === "category group/category") || dataRows.some(row => row.some(cell => cell.startsWith("Transfer : "))),
    ...values,
  };
}
