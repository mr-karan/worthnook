import { brandOfPayee, knownName } from "./brands.ts";

/** How a payment line on an Indian bank or card statement starts. Anything else is a name somebody chose. */
const RAIL = /^(?:(?:to|by)\s+transfer\b|wdl\s+tfr\b|dep\s+tfr\b|upi(?:out|in)?[-/\s]|upi-|pos\b|ecom\s+pur\b|me\s+dc\s+si\b|(?:neft|imps|rtgs|n?ach)[-/\s]|mmt\/imps)/iu;
/** A payment gateway before the shop it collects for, such as RAZ*SWIGGY. */
const GATEWAY = /^(?:raz|rzp|razorpay|pyu|payu|ccavenue|cca|bdsk|paytm|ppsl|cashfree|cf)\s*\*\s*/iu;
/** Pieces that say how it was paid, and never to whom. */
const NOT_A_NAME = /^(?:upi|upiout|upiin|pos|ecom|pur|ecom pur|me dc si|neft|imps|rtgs|nach|ach|mmt|dr|cr|d|c|p2m|p2a|p2p|p2v|to|by|transfer|(?:to|by) transfer|(?:wdl|dep) tfr|(?:neft|rtgs|imps|ach) ?[cd]r?|na|null|pay(?:ment)?(?: (?:from|to|via|for|on)\b.*)?|paid(?: via\b.*)?|sent(?: (?:using|from|via)\b.*)?|collect|mandate|upi ?(?:intent|payment|transaction|mandate)?|hdfc|icic|icici|sbin|utib|yesb|kkbk|punb|barb|cnrb|idfb|indb|fdrl|ratn|airp|pytm|ptys?|\w+ bank(?: .*)?|bank of \w+.*)$/iu;
const REFERENCE = /^(?:[a-z]{4}0[a-z0-9]{6}|[\dx*]{4,}|[a-z]{0,6}\d{6,}\w*|\d{1,2}:\d{2}(?::\d{2})?)$/iu;
const MASKED_CARD = /\b\d{2,6}[x*]{2,}\d{0,4}\b|\b[x*]{4,}\d{2,4}\b|\b\d{12,19}\b/giu;
const CITY = /\s+(?:bangalore|bengaluru|mumbai|navi mumbai|new delhi|delhi|gurgaon|gurugram|noida|hyderabad|chennai|pune|kolkata|ahmedabad|jaipur|kochi|cochin|lucknow|indore|goa|thane|chandigarh|mysore|mysuru|ind?|india)$/iu;
/** A bank cuts long names short. Fewer letters than this could start many names. */
const CUT_SHORT = 9;

const readable = (name: string) => name === name.toUpperCase()
  ? name.toLowerCase().replace(/(^|[\s(&.-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase()) : name;

function brandName(name: string): string | null {
  const brand = brandOfPayee(name);
  // A bank or a payment app on the line moved the money. It did not sell anything.
  if (brand?.category) return brand.name;
  return name.length >= CUT_SHORT ? knownName(name) : null;
}

/**
 * The shop or person in a line as a bank prints it: "UPI-SWIGGY-swiggy@icici-ICIC0000001-634512907745-UPI" is Swiggy.
 * Null when the text is not such a line, or names nobody.
 */
export function payeeFromStatement(text: string): string | null {
  const line = text.trim().replace(/\s+/gu, " ");
  if (GATEWAY.test(line)) return payeeName(line.replace(GATEWAY, ""));
  // Only a company's legal name is replaced outside a payment line, and only in the capitals a statement is printed in.
  if (!RAIL.test(line)) return line === line.toUpperCase() ? knownName(line) : null;

  const toPerson = /(?:^|[/-])p2[ap](?:[/-]|$)/iu.test(line);
  const pieces = line.replace(MASKED_CARD, "/").split(/\s*[/]\s*|-{1,2}(?=\S)|\s+-\s+/u)
    .map(piece => piece.replace(/^(?:pos(?:\s+atm)?(?:\s+purch(?:\s+othpg)?)?|ecom\s+pur|me\s+dc\s+si|ach\s+[cd]|neft\s+[cd]r)\b[\s-]*/iu, "").replace(/^\d{6,}\s+/u, "").trim());
  const names = pieces.filter(piece => !piece.includes("@") && /\p{L}{3}/u.test(piece) && !NOT_A_NAME.test(piece) && !REFERENCE.test(piece));
  const handle = pieces.find(piece => piece.includes("@"))?.split("@")[0]!.replace(/[._\d]+/gu, " ").trim() ?? "";
  // A person can be called Zara, and a shop's QR code names only the app that printed it.
  const brand = toPerson ? null : [names[0] ?? "", handle].map(brandName).find(Boolean) ?? null;
  return brand ?? (names[0] ? payeeName(names[0], toPerson) : null);
}

function payeeName(printed: string, isPerson = false): string | null {
  const name = printed.replace(CITY, "").trim();
  if (!name) return null;
  return (isPerson ? null : brandName(name)) ?? readable(name);
}
