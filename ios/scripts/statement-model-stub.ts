// A stand-in for the model API, for UI tests and fixtures only. It answers the
// server's statement_rows call by reading the numbered lines it was sent as
// "Date | Narration | Ref | Amount | DR or CR | Balance" cells, the layout of
// ios/WorthnookUITests/Fixtures/statement.csv. The server still grounds every
// row against the file and reconciles it against the ledger. Every other route
// gets an empty answer, so the server treats it as "no suggestion", except a
// bank message: it reads "Rs <amount> ... at <payee>." and names no account, so
// the server cannot book it and keeps it for a person to add. A Quick Entry
// note reads "<amount> <payee> ... [yesterday] [from <account>]".
//
// Usage: bun ios/scripts/statement-model-stub.ts --port <port>
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { port: { type: "string" } } });
if (!values.port) throw new Error("Usage: bun statement-model-stub.ts --port <port>");

type Message = { role: string; content: unknown };

function titleCase(text: string): string {
  return text.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statementAnswer(user: string) {
  const rows: Record<string, unknown>[] = [];
  let openingBalance: string | null = null;
  let closingBalance: string | null = null;
  const toRead = user.includes("LINES TO READ") ? user.split("LINES TO READ")[1]! : user;
  for (const [, number, text] of toRead.matchAll(/^L(\d+)\| (.*)$/gm)) {
    const cells = text!.split(" | ");
    if (cells[0] === "Opening balance") openingBalance = cells.at(-1) ?? null;
    if (cells[0] === "Closing balance") closingBalance = cells.at(-1) ?? null;
    const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[0] ?? "");
    if (!date) continue;
    const [narration = "", reference = "", amount = "", side = "", balance = ""] = cells.slice(1);
    rows.push({
      line: Number(number),
      date: `${date[3]}-${date[2]}-${date[1]}`,
      description: narration,
      payee: narration.split("-")[1] ? titleCase(narration.split("-")[1]!) : null,
      amount,
      direction: side === "CR" ? "credit" : "debit",
      balance: balance || null,
      reference: reference || null,
    });
  }
  return { rows, openingBalance, closingBalance };
}

function smsAnswer(user: string) {
  const body = /^<body>: (.*)$/m.exec(user)?.[1] ?? "";
  const amount = /Rs\.? ?([\d,]+(?:\.\d{1,2})?)/.exec(body)?.[1];
  const payee = /\bat ([^.]+)\./.exec(body)?.[1] ?? null;
  return {
    is_transaction: amount !== undefined, amount_cents: amount ? Math.round(Number(amount.replaceAll(",", "")) * 100) : null,
    is_income: false, currency: "INR", payee, account_hint: null, category_hint: null,
    date: null, bank_ref: null, kind: "purchase", confidence: 0.9,
  };
}

function quickEntryAnswer(user: string) {
  const note = String(JSON.parse(/^<note>: (.*)$/m.exec(user)?.[1] ?? '""'));
  const words = note.match(/^([\d,]+(?:\.\d{1,2})?)\s+(\S+)/);
  const today = /^today: (\d{4}-\d{2}-\d{2})$/m.exec(user)?.[1];
  let date: string | null = null;
  if (today && /\byesterday\b/i.test(note)) {
    const day = new Date(`${today}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    date = day.toISOString().slice(0, 10);
  }
  return {
    amount_minor: words ? Math.round(Number(words[1]!.replaceAll(",", "")) * 100) : null,
    is_income: false, payee: words?.[2] ? titleCase(words[2]) : null,
    account_hint: /\bfrom (\w+)/i.exec(note)?.[1] ?? null, category_hint: null,
    notes: null, date, currency: null, confidence: 0.9,
  };
}

Bun.serve({
  port: Number(values.port),
  hostname: "127.0.0.1",
  async fetch(request) {
    if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/chat/completions")) {
      return new Response("not found", { status: 404 });
    }
    const body = await request.json() as { messages: Message[] };
    const system = String(body.messages.find((message) => message.role === "system")?.content ?? "");
    const user = body.messages.findLast((message) => message.role === "user")?.content;
    const answer = system.includes("statement") && typeof user === "string" && user.includes("<<<STATEMENT")
      ? statementAnswer(user)
      : typeof user === "string" && user.includes("<sender>:") ? smsAnswer(user)
      : typeof user === "string" && user.includes("<note>:") ? quickEntryAnswer(user) : { suggestions: [] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
  },
});
console.log(`statement model stub on 127.0.0.1:${values.port}`);
