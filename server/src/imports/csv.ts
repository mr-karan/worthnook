import { z } from "zod";

import { DomainError } from "../errors.ts";
import { NAME_MAX_CHARS, TEXT_MAX_CHARS } from "../limits.ts";
import { payeeFromStatement } from "../merchants/statement.ts";
import { EARLIEST_TRANSACTION_DATE, isValidYmd } from "../time.ts";
import type { Entry, Issue } from "./write.ts";

const column = z.int().nonnegative();
const columns = z.strictObject({
  date: column, amount: column.optional(), out: column.optional(), in: column.optional(),
  account: column.optional(), fixedAccount: z.string().trim().min(1).max(NAME_MAX_CHARS).optional(),
  payee: column.optional(), category: column.optional(), categoryGroup: column.optional(), note: column.optional(), cleared: column.optional(),
  currency: column.optional(), transferAccount: column.optional(),
}).refine(c => (c.amount !== undefined && c.in === undefined && c.out === undefined) ||
  (c.amount === undefined && c.in !== undefined && c.out !== undefined), "Choose one amount or both money out and money in")
  .refine(c => (c.account === undefined) !== (c.fixedAccount === undefined), "Choose one account or an account column")
  .refine(c => c.categoryGroup === undefined || c.category !== undefined, "Choose the category column too")
  .refine(c => {
    const indexes = Object.values(c).filter(value => typeof value === "number");
    return new Set(indexes).size === indexes.length;
  }, "Choose each column only once");

export const csvOptions = z.strictObject({
  encoding: z.enum(["utf-8", "windows-1252"]).default("utf-8"),
  delimiter: z.enum([",", ";", "\t", "|"]).default(","),
  headerRow: z.int().nonnegative().default(1).describe("One-based record number, or zero for no header"),
  columns: columns.optional().describe("Zero-based column numbers. Omit to see the columns and samples."),
  dateOrder: z.enum(["YMD", "DMY", "MDY"]).default("YMD"),
  decimal: z.enum([".", ","]).default("."),
  grouping: z.enum(["", ",", ".", " ", "'", "\u00a0", "\u202f"]).default(""),
  flipSign: z.boolean().default(false),
  currency: z.string().regex(/^[A-Z]{3}$/),
}).refine(o => o.decimal !== o.grouping, "Choose different decimal and grouping marks");

type Options = z.output<typeof csvOptions>;
type Format = Options & { digits: number; latest: string; amountPattern: RegExp };
const limit = 25_000;
const maxColumns = 200;
const maxValueChars = 64;
const unclosed = "Unclosed quote.";
const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** Keep physical line numbers even when one record spans several lines. */
function* records(text: string, delimiter: string) {
  let line = 1, i = 0;
  while (i < text.length) {
    const row = line, fields: string[] = [];
    let reason = "";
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
        if (i === text.length) reason = unclosed;
        else i++;
      } else {
        while (i < text.length && text[i] !== delimiter && text[i] !== "\r" && text[i] !== "\n") {
          if (text[i] === '"') reason = "Unexpected quote.";
          i++;
        }
        fields.push(text.slice(start, i));
      }
      if (fields.length > maxColumns) throw new DomainError(`Use at most ${maxColumns} columns.`, 422, "too_many_columns", { row });
      if (text[i] === delimiter) { i++; continue; }
      if (i < text.length && text[i] !== "\r" && text[i] !== "\n") {
        reason = "Unexpected text after a closing quote.";
        while (i < text.length && text[i] !== "\r" && text[i] !== "\n") i++;
      }
      if (text[i] === "\r") i++;
      if (text[i] === "\n") i++;
      line++;
      break;
    }
    yield { row, fields, reason };
  }
}

/** Only the ledger's own currency sign or code may stand next to an amount. No two parts match the same spaces, so a padded cell takes linear time. */
function amountPattern(currency: string) {
  const sign = new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
    .formatToParts(0).find(part => part.type === "currency")!.value;
  const mark = `(?:(?:${RegExp.escape(sign)}|${currency})\\s*)?`;
  return new RegExp(`^(\\()?([+-])?\\s*${mark}([+-])?(\\d[\\d.,'\\s]*)${mark}(\\))?(dr|cr)?$`, "i");
}

function amount(value: string, { decimal, grouping, digits, amountPattern }: Format) {
  const [, open, before, after, number = "", close, side] = amountPattern.exec(value) ?? [];
  const signs = [open, before, after, side].filter(Boolean);
  if (signs.length > 1 || Boolean(open) !== Boolean(close)) throw new Error("Use one sign: a minus, brackets, or Dr and Cr.");
  const negative = ["(", "-", "dr"].includes(signs[0]?.toLowerCase() ?? "");
  const parts = number.trimEnd().split(decimal);
  const [whole = "", fraction = ""] = parts;
  const groups = grouping ? whole.split(grouping) : [whole];
  const grouped = groups.join(",");
  if (parts.length > 2 || !/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})$/.test(grouped)
      || (grouping !== "," && whole.includes(","))
      || (parts.length === 2 && !/^\d+$/.test(fraction)) || fraction.length > digits) {
    throw new Error(`Check the amount and separators. Use at most ${digits} decimal places.`);
  }
  // Convert once, after the string is a whole number of minor units.
  const cents = Number(groups.join("") + fraction.padEnd(digits, "0"));
  if (!Number.isSafeInteger(cents)) throw new Error("Amount is out of range.");
  return negative ? -cents : cents;
}

function parseDate(value: string, order: string, latest: string) {
  let text = value.replace(/[T ,]+\d{1,2}:\d{2}.*$/, "");
  const named = /^(?<day>\d{1,2})[-/. ](?<month>[a-z]{3,9})[-/., ]+(?<year>\d{4}|\d{2})$/i.exec(text)
    ?? /^(?<month>[a-z]{3,9})\.? (?<day>\d{1,2}),? (?<year>\d{4})$/i.exec(text);
  if (named) {
    const { day, month, year } = named.groups!;
    text = [day, months.findIndex(name => name.startsWith(month!.toLowerCase())) + 1, year].join("-");
    order = "DMY";
  }
  const parts = text.split(/[-./]/);
  const part = (key: string) => parts[order.indexOf(key)]!;
  // With the year first, two digits look the same as a day, so ask for all four.
  if (/^\d{1,4}([-./])\d{1,2}\1\d{1,4}$/.test(text) && part("D").length <= 2
      && (part("Y").length === 4 || (part("Y").length === 2 && order !== "YMD"))) {
    const date = [part("Y").padStart(4, "20"), part("M").padStart(2, "0"), part("D").padStart(2, "0")].join("-");
    if (isValidYmd(date) && date >= EARLIEST_TRANSACTION_DATE && date <= latest) return date;
  }
  const words = { YMD: "year, month, day", DMY: "day, month, year", MDY: "month, day, year" }[order];
  throw new Error(`No real date between ${EARLIEST_TRANSACTION_DATE} and ${latest} when read as ${words}.`);
}

function entry(row: number, fields: string[], o: Format): Entry {
  const c = o.columns!;
  const get = (i?: number) => i === undefined ? "" : fields[i]!.trim();
  const name = (i?: number) => {
    if (i !== undefined && fields[i]!.length > NAME_MAX_CHARS) throw new Error(`Names can have at most ${NAME_MAX_CHARS} characters.`);
    return get(i);
  };
  const short = (i: number | undefined) => {
    const value = get(i);
    if (value.length > maxValueChars) throw new Error(`Dates and amounts can have at most ${maxValueChars} characters.`);
    return value;
  };
  const account = c.fixedAccount ?? name(c.account);
  if (!account) throw new Error("Missing account.");
  if (c.currency !== undefined && get(c.currency) !== o.currency) throw new Error(`Currency must be ${o.currency}.`);
  if (!get(c.date)) throw new Error("The date is empty.");
  const date = parseDate(short(c.date), o.dateOrder, o.latest);
  let cents: number;
  if (c.amount !== undefined) cents = amount(short(c.amount), o);
  else {
    const out = get(c.out) ? amount(short(c.out), o) : 0;
    const into = get(c.in) ? amount(short(c.in), o) : 0;
    if (out < 0 || into < 0 || (out && into) || (!get(c.out) && !get(c.in))) throw new Error("Use one non-negative amount in money in or money out.");
    cents = into - out;
  }
  const flag = get(c.cleared).toLowerCase();
  if (!["", "0", "1", "y", "n", "yes", "no", "true", "false", "cleared", "uncleared", "reconciled"].includes(flag)) throw new Error("Unrecognised cleared value.");
  const notes = c.note === undefined ? null : fields[c.note] || null;
  if (notes && notes.length > TEXT_MAX_CHARS) throw new Error(`Notes can have at most ${TEXT_MAX_CHARS} characters.`);
  const category = name(c.category) || null, group = name(c.categoryGroup);
  const grouped = category && group ? { group, name: category } : undefined;
  if (grouped && group.length + category!.length + 2 > NAME_MAX_CHARS) throw new Error(`A category and its group can have at most ${NAME_MAX_CHARS - 2} characters together.`);
  const payeeName = name(c.payee) || null, shop = payeeName && payeeFromStatement(payeeName);
  return { row, account, date, amountCents: o.flipSign ? -cents : cents, payeeName: shop || payeeName,
    category: grouped ? `${group}: ${category}` : category, ...(grouped && { grouped }), notes: shop ? notes ?? payeeName : notes, ...(shop && { printed: { payeeName, notes } }), transferAccount: name(c.transferAccount) || null,
    cleared: c.cleared === undefined || ["1", "y", "yes", "true", "cleared", "reconciled"].includes(flag) };
}

export function readCsv(bytes: Uint8Array, options: Options, digits: number, latest: string, leaveOut: number[] = []) {
  let text: string;
  try {
    text = new TextDecoder(options.encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new DomainError("The file does not match the chosen encoding.", 400, "invalid_encoding");
  }
  const entries: Entry[] = [], refused: Issue[] = [], skipped: Issue[] = [];
  const format = { ...options, digits, latest, amountPattern: amountPattern(options.currency) };
  const left = new Set(leaveOut);
  let columns: { name: string; samples: string[] }[] = [];
  let record = 0, total = 0;
  for (const { row, fields, reason } of records(text, options.delimiter)) {
    if (++record > options.headerRow + limit * 2) throw new DomainError("The file has too many lines.", 413, "too_many_entries", { row });
    if (record < options.headerRow) continue;
    if (record === options.headerRow || (record === 1 && !options.headerRow)) {
      columns = fields.map((name, i) => ({ name: options.headerRow ? name.slice(0, NAME_MAX_CHARS) : String(i + 1), samples: [] }));
      if (record === options.headerRow) {
        if (reason) refused.push({ row, code: reason === unclosed ? "unclosed_quote" : "bad_header", reason });
        continue;
      }
    }
    if (fields.every(field => !field.trim())) continue;
    if (++total > limit) throw new DomainError(`Import at most ${limit} entries at a time.`, 413, "too_many_entries", { row });
    // An unclosed quote takes in the rest of the file, so nobody can leave out that row alone.
    if (left.has(row) && reason !== unclosed) {
      skipped.push({ row, reason: "Left out by you." });
      continue;
    }
    while (fields.length > columns.length && !fields.at(-1)) fields.pop();
    try {
      if (reason) throw new Error(reason);
      if (fields.length !== columns.length) throw new Error(`Expected ${columns.length} columns, found ${fields.length}.`);
      if (fields.some(s => s.includes("\0"))) throw new Error("Unexpected null character.");
      if (total <= 5) fields.forEach((value, i) => columns[i]!.samples.push(value.slice(0, NAME_MAX_CHARS)));
      if (!options.columns) continue;
      if (Object.values(options.columns).some(i => typeof i === "number" && i >= fields.length)) throw new Error("A chosen column is missing.");
      entries.push(entry(row, fields, format));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      refused.push({ row, code: reason === unclosed ? "unclosed_quote" : "bad_row", reason: error.message,
        text: fields.map(field => field.trim().slice(0, 60)).filter(Boolean).join(", ").slice(0, 120) });
    }
  }
  if (!total) refused.push({ row: Math.max(1, options.headerRow), code: "no_rows", reason: "No data rows found." });
  return { columns, total, entries, refused, skipped };
}
