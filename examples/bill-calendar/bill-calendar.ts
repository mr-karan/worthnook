// Writes the next due date of each active Worthnook bill to a calendar file. It needs an app token that can read bills.
import { writeFileSync } from "node:fs";
import createClient from "openapi-fetch";

import type { paths } from "./worthnook.d.ts";

const { WORTHNOOK_URL: baseUrl, WORTHNOOK_TOKEN: token } = process.env;
if (!baseUrl || !token) stop("Set WORTHNOOK_URL and WORTHNOOK_TOKEN.");
const file = process.argv[2] ?? "bills.ics";

const worthnook = createClient<paths>({ baseUrl, headers: { authorization: `Bearer ${token}` } });
const [bills, settings] = await Promise.all([worthnook.GET("/api/v1/bills"), worthnook.GET("/api/v1/settings")]);
// Worthnook says what is wrong, such as an area this app may not read.
if (!bills.data) stop(bills.error.error);
if (!settings.data) stop(settings.error.error);

// Amounts are whole minor units, and money out is negative.
const { currencyCode, minorDigits } = settings.data;
const money = new Intl.NumberFormat(undefined, { style: "currency", currency: currencyCode, minimumFractionDigits: 0, maximumFractionDigits: minorDigits });
const due = bills.data.bills.filter(bill => bill.active && bill.amountCents < 0);

const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Worthnook//Bill calendar//EN", "X-WR-CALNAME:Bills", ...due.flatMap(bill => {
  // At 9:00, as many days before as the bill's reminder says.
  const hours = 9 - 24 * bill.remindDaysBefore;
  const title = text(`${bill.name}: ${money.format(-bill.amountCents / 10 ** minorDigits)}`);
  return [
    "BEGIN:VEVENT", `UID:${bill.id}-${bill.nextDueDate}@worthnook`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${bill.nextDueDate.replaceAll("-", "")}`, `SUMMARY:${title}`,
    `DESCRIPTION:${text(`Paid from ${bill.accountName}${bill.autopay ? ", automatically" : ""}`)}`,
    "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${title}`, `TRIGGER:${hours < 0 ? "-" : ""}PT${Math.abs(hours)}H`, "END:VALARM", "END:VEVENT",
  ];
}), "END:VCALENDAR"];

// Only you can read the file, because it holds your bills.
writeFileSync(file, lines.map(fold).join("\r\n") + "\r\n", { mode: 0o600 });
console.log(`Wrote ${due.length} bills to ${file}.`);

function text(value: string) {
  return value.replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
}

/** A calendar line has at most 75 bytes, and the next one goes on after a space. */
function fold(line: string) {
  const parts = [""];
  for (const char of line) {
    if (Buffer.byteLength(parts.at(-1)! + char) > 74) parts.push("");
    parts[parts.length - 1] += char;
  }
  return parts.join("\r\n ");
}

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
