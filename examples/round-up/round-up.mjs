// Rounds up each new purchase and moves the difference to a savings category. It needs an app token that can read transactions and change the plan.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const { WORTHNOOK_URL: server, WORTHNOOK_TOKEN: token } = process.env;
if (!server || !token) stop("Set WORTHNOOK_URL and WORTHNOOK_TOKEN.");
const [savings, step = "10"] = process.argv.slice(2);
if (!savings || !(Number(step) > 0)) stop('Name the savings category and what to round up to, such as "Vacation" 10.');

const { currencyCode, minorDigits } = await call("settings");
const money = minor => (minor / 10 ** minorDigits).toLocaleString(undefined, { style: "currency", currency: currencyCode, minimumFractionDigits: minorDigits, maximumFractionDigits: minorDigits });
const unit = Math.round(Number(step) * 10 ** minorDigits);
if (unit < 1) stop(`${step} is too small for ${currencyCode}.`);

const plan = await call("budget/plan");
const categories = plan.groups.flatMap(group => group.categories).filter(row => !row.isCreditCardPayment);
const found = categories.filter(row => row.categoryName === savings);
if (found.length !== 1) stop(found.length ? `More than one category is named ${savings}.` : `There is no category named ${savings}.`);
const to = found[0].categoryId;

// This budget month's purchases, a page at a time. Refunds and transfers are not among them.
const purchases = [];
let cursor;
do {
  const { startDate, endDate } = plan.period;
  const page = await call("transactions/search?" + new URLSearchParams({ metric: "gross", startDate, endDate, limit: "200", ...cursor && { cursor } }));
  purchases.push(...page.transactions);
  cursor = page.nextCursor;
} while (cursor);

const file = "round-up.json";
const first = !existsSync(file);
const seen = new Set(first ? [] : JSON.parse(readFileSync(file, "utf8")));
// Saved before any money moves. If a run is cut short, a purchase is left out rather than rounded up twice.
writeFileSync(file, JSON.stringify(purchases.map(purchase => purchase.id)), { mode: 0o600 });
if (first) {
  console.log("Ready. The next run rounds up purchases logged after this one.");
  process.exit();
}

for (const { categoryId, categoryName, availableCents } of categories) {
  if (categoryId === to) continue;
  const amountCents = purchases.filter(purchase => purchase.categoryId === categoryId && !seen.has(purchase.id))
    .reduce((sum, { amountCents }) => sum + (unit - -amountCents % unit) % unit, 0);
  if (!amountCents) continue;
  if (amountCents > availableCents) {
    console.log(`${categoryName} has too little left to move ${money(amountCents)}.`);
    continue;
  }
  await call("budget/move", { month: plan.month, fromCategoryId: categoryId, toCategoryId: to, amountCents });
  console.log(`Moved ${money(amountCents)} from ${categoryName} to ${savings}.`);
}

/** Reads, or writes when there is a body. Worthnook says what is wrong, such as an area this app may not change. */
async function call(path, body) {
  const reply = await fetch(new URL("/api/v1/" + path, server), {
    method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  }).catch(error => stop(`Can't reach ${server}: ${error.message}`));
  const data = await reply.json().catch(() => ({}));
  return reply.ok ? data : stop(data.error ?? `The server answered ${reply.status}.`);
}

function stop(message) {
  console.error(message);
  process.exit(1);
}
