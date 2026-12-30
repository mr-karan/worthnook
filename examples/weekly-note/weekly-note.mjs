// Sends a short note about the last seven days of spending to your phone. It needs an app token that can read reports.
const { WORTHNOOK_URL: server, WORTHNOOK_TOKEN: token, NTFY_URL: topic } = process.env;
if (!server || !token) stop("Set WORTHNOOK_URL and WORTHNOOK_TOKEN.");

const { currencyCode, minorDigits, timezone } = await read("settings");
const money = minor => (minor / 10 ** minorDigits).toLocaleString(undefined, { style: "currency", currency: currencyCode, minimumFractionDigits: minorDigits, maximumFractionDigits: minorDigits, trailingZeroDisplay: "stripIfInteger" });
// The date where the budget is kept, which may not be the date where this runs.
const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: timezone }) + "T00:00:00Z").getTime();
const day = ago => new Date(today - ago * 86_400_000).toISOString().slice(0, 10);

const [week, before] = await Promise.all([
  read(`reports/period?startDate=${day(6)}&endDate=${day(0)}`),
  read(`reports/period?startDate=${day(13)}&endDate=${day(7)}`),
]);
const change = week.spendingCents - before.spendingCents;
const most = week.categories.filter(row => row.spendingCents > 0).sort((a, b) => b.spendingCents - a.spendingCents).slice(0, 3);
const note = [
  `${money(week.spendingCents)} spent in the last 7 days, ${change ? `${money(Math.abs(change))} ${change > 0 ? "more" : "less"} than` : "the same as"} the 7 days before.`,
  ...most.map(row => `${row.name}: ${money(row.spendingCents)}`),
].join("\n");

if (topic) {
  const reply = await fetch(topic, { method: "POST", headers: { title: "Your week" }, body: note })
    .catch(error => stop(`Can't reach the topic: ${error.message}`));
  if (!reply.ok) stop(`The topic answered ${reply.status}.`);
  console.log("Sent.");
} else {
  console.log(note);
}

/** Worthnook says what is wrong, such as an area this app may not read. */
async function read(path) {
  const reply = await fetch(new URL("/api/v1/" + path, server), { headers: { authorization: `Bearer ${token}` } })
    .catch(error => stop(`Can't reach ${server}: ${error.message}`));
  const data = await reply.json().catch(() => ({}));
  return reply.ok ? data : stop(data.error ?? `The server answered ${reply.status}.`);
}

function stop(message) {
  console.error(message);
  process.exit(1);
}
