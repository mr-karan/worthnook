import { formatYmdParts, isValidYmd } from "../../time.ts";


const MONTHS: ReadonlyMap<string, number> = new Map([
  ["jan", 1], ["feb", 2], ["mar", 3], ["apr", 4], ["may", 5], ["jun", 6],
  ["jul", 7], ["aug", 8], ["sep", 9], ["oct", 10], ["nov", 11], ["dec", 12],
]);

// Day first, as Indian banks print; a month-first statement reads as another date or fails, so it never grounds by accident.
const ISO_DATE = /(\d{4})-(\d{2})-(\d{2})/g;
const NUMERIC_DATE = /(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/g;
const NAMED_DATE = /(?<!\d)(\d{1,2})[\s/-]?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b[\s/,'’-]*(\d{4}|\d{2})(?!\d)/gi;

function fullYear(text: string): number {
  return text.length === 2 ? 2000 + Number(text) : Number(text);
}

function ymd(year: number, month: number | undefined, day: number): string | null {
  if (month === undefined) return null;
  const value = formatYmdParts(year, month, day);
  return isValidYmd(value) ? value : null;
}

const MONTH_DAY = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?![\d,]*\s*\d{4})(?!\d)/gi;

/** Month-first dates printed without a year ("August 07", as Amex prints), as `MM-DD`. */
export function monthDaysInText(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(MONTH_DAY)) {
    const value = ymd(2000, MONTHS.get((m[1] ?? "").toLowerCase().slice(0, 3)), Number(m[2]));
    if (value) found.push(value.slice(5));
  }
  return found;
}

/** Every calendar date written in `text`, as `YYYY-MM-DD`, in reading order. */
export function datesInText(text: string): string[] {
  const found: { at: number; value: string }[] = [];
  for (const m of text.matchAll(ISO_DATE)) {
    const value = ymd(Number(m[1]), Number(m[2]), Number(m[3]));
    if (value) found.push({ at: m.index, value });
  }
  for (const m of text.matchAll(NUMERIC_DATE)) {
    const [, day = "", month = "", year = ""] = m;
    const value = ymd(fullYear(year), Number(month), Number(day));
    if (value) found.push({ at: m.index, value });
  }
  for (const m of text.matchAll(NAMED_DATE)) {
    const [, day = "", month = "", year = ""] = m;
    const value = ymd(fullYear(year), MONTHS.get(month.toLowerCase().slice(0, 3)), Number(day));
    if (value) found.push({ at: m.index, value });
  }
  return found.sort((a, b) => a.at - b.at).map((item) => item.value);
}

export interface MoneyFigure {
  /** Absolute value in minor units at the account currency's scale. */
  minorUnits: number;
  /** -1 or 1 when the figure carries its own sign or Dr/Cr marker, else null. */
  sign: -1 | 1 | null;
}

const CURRENCY_PREFIX = /^(?:₹|rs\.?|inr|usd|\$|eur|€|gbp|£|jpy|¥)\s*/i;
const GROUPED = /^\d{1,3}(?:,\d{2,3})+(?:\.\d+)?$/;
const PLAIN = /^\d+(?:\.\d+)?$/;

/** Null for more fraction digits than the currency has, because rounding would invent money the statement did not print. */
export function parseMoney(raw: string, minorDigits: number): MoneyFigure | null {
  let text = raw.trim().replace(/\s+/g, " ");
  if (text === "") return null;
  let sign: -1 | 1 | null = null;
  const marker = /\s*\b(dr|cr)\.?$/i.exec(text);
  if (marker) {
    sign = marker[1]?.toLowerCase() === "dr" ? -1 : 1;
    text = text.slice(0, marker.index).trim();
  }
  if (/^\(.*\)$/.test(text)) {
    sign = -1;
    text = text.slice(1, -1).trim();
  }
  if (text.startsWith("-") || text.endsWith("-")) {
    sign = -1;
    text = text.replace(/^-|-$/g, "").trim();
  } else if (text.startsWith("+")) {
    sign = 1;
    text = text.slice(1).trim();
  }
  text = text.replace(CURRENCY_PREFIX, "").trim();
  if (!GROUPED.test(text) && !PLAIN.test(text)) return null;
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  const significant = fraction.replace(/0+$/, "");
  if (significant.length > minorDigits) return null;
  const minorUnits = Number(whole) * 10 ** minorDigits + Number(fraction.padEnd(minorDigits, "0").slice(0, minorDigits) || "0");
  if (!Number.isSafeInteger(minorUnits)) return null;
  return { minorUnits, sign };
}

const MARKED_FIGURE = /(?<![\d.,])\d[\d,]*(?:\.\d+)?(?:\s?(?:cr|dr)\b\.?)?/gi;

/** For each place `text` writes `minorUnits`: 1 for a Cr after it, -1 for a Dr, null for no marker. */
export function signMarkersOf(text: string, minorUnits: number, minorDigits: number): (-1 | 1 | null)[] {
  return [...text.matchAll(MARKED_FIGURE)]
    .map((m) => parseMoney(m[0], minorDigits))
    .filter((figure) => figure?.minorUnits === minorUnits)
    .map((figure) => figure?.sign ?? null);
}
