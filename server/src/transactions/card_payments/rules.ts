// The one card-payment classifier, fail-closed: the legs arrive independently with unrelated wording, often a day apart.

export type CardPaymentSide = "bank_debit" | "card_credit";
export type CardPaymentConfidence = "strong" | "weak";

export interface CardPaymentSignal {
  side: CardPaymentSide;
  confidence: CardPaymentConfidence;
  /** Issuer / card wording found in the text ("axis magnus", "american express"). */
  issuerHint: string | null;
  matchedOn: string;
}

const REFUND_WORDS = /\b(refund|refunded|reversal|reversed|cashback|cash\s*back|reward|chargeback|dispute)\b/;

/** Purchase text names an issuer's card, which the weak tier matches, so purchase wording must win. */
const PURCHASE_WORDS = /\b(spent|purchase[sd]?|used at|txn at|charged at|swiped|pos txn|ecom txn)\b/;

/** Order matters only for `matchedOn`. */
const BANK_DEBIT_STRONG: Array<[string, RegExp]> = [
  ["cred", /\bcred\b|cred\.club|payment on cred|indiaideas\s*\/\s*cred/],
  ["credit-card-payment", /credit\s*card\s*(?:bill\s*)?(?:payment|pay|pmt)|\bcc\s*(?:bill\s*)?(?:payment|pay|pmt)\b|card\s*(?:bill\s*)?payment|card\s*bill\b/],
  ["autopay-card", /auto\s*pay(?:ment)?.*\b(?:card|cc)\b|\b(?:card|cc)\b.*auto\s*pay(?:ment)?/],
  ["amex", /american\s*express|\bamex\b|\baebc\d/],
  ["billdesk-card", /billdesk.*\b(?:card|cc)\b|\b(?:card|cc)\b.*billdesk/],
  ["bbps-card", /\bbbps\b.*\b(?:card|cc)\b|\b(?:card|cc)\b.*\bbbps\b/],
];

const BANK_DEBIT_WEAK: Array<[string, RegExp]> = [
  ["card-product", /magnus|infinia|diners|regalia|millennia|\batlas\b|\bace\b|sbi\s*card|onecard|(?:icici|axis|hdfc|kotak|idfc|indusind|yes|rbl|au)\s*(?:bank\s*|first\s*)?card\b/],
];

const CARD_CREDIT_STRONG: Array<[string, RegExp]> = [
  ["payment-received", /payment\s*(?:received|recd|rcvd|credited|credit)\b|payment\s*[-–]?\s*thank\s*you|thank\s*you\s*for\s*(?:your\s*)?payment/],
  ["bbps", /\bbbps\b/],
  ["payment-credited-to-card", /\bpayment\b.{0,80}?\bcredited to your (?:credit )?card\b/],
  ["cred", /\bcred\b|cred\.club/],
  // A card-side row often names the issuer, e.g. payee "Axis Bank Credit Card"; refund wording is excluded earlier.
  ["credit-card-named", /credit\s*card/],
];

const CARD_CREDIT_WEAK: Array<[string, RegExp]> = [
  ["bank-rail-credit", /\b(?:neft|imps|upi|rtgs|ach|nach|autopay|auto\s*debit|standing\s*instruction)\b/],
];

/** Most specific first. Products match as substrings because CRED glues them ("Ccaxismagnus"); short codes keep word boundaries. */
const ISSUER_HINTS: Array<[string, RegExp]> = [
  ["american express", /american\s*express|amex|aebc\d/],
  ["axis magnus", /magnus/],
  ["hdfc infinia", /infinia/],
  ["hdfc diners", /diners/],
  ["hdfc regalia", /regalia/],
  ["hdfc millennia", /millennia/],
  ["axis atlas", /\batlas\b/],
  ["axis ace", /\bace\b/],
  ["sbi card", /\bsbi\s*card\b|sbicard/],
  ["onecard", /onecard/],
  ["axis", /\baxis\b|axisb|utib\d|ccaxis/],
  ["hdfc", /hdfc/],
  ["icici", /icici/],
  ["kotak", /kotak/],
  ["idfc", /idfc/],
  ["indusind", /indusind/],
  ["yes bank", /\byes\s*bank\b/],
  ["rbl", /\brbl\b/],
  ["au bank", /\bau\s*(?:small\s*finance\s*)?bank\b/],
  ["sbi", /\bsbi\b/],
];

function normalise(...values: Array<string | null | undefined>): string {
  return values
    .filter((v): v is string => Boolean(v))
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9@./-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstMatch(text: string, rules: Array<[string, RegExp]>): string | null {
  for (const [name, pattern] of rules) {
    if (pattern.test(text)) return name;
  }
  return null;
}

export function extractIssuerHint(text: string): string | null {
  const t = normalise(text);
  for (const [name, pattern] of ISSUER_HINTS) {
    if (pattern.test(t)) return name;
  }
  return null;
}

/** Refund wording beats everything. Amount sign must agree with the side: bank leg debit, card leg credit. */
export function detectCardPayment(input: {
  payeeName: string | null;
  notes: string | null;
  amountCents: number;
  accountKind: string;
}): CardPaymentSignal | null {
  const text = normalise(input.payeeName, input.notes);
  if (!text || input.amountCents === 0) return null;
  if (REFUND_WORDS.test(text)) return null;
  const issuerHint = extractIssuerHint(text);

  if (input.accountKind === "credit_card") {
    if (input.amountCents <= 0) return null;
    const strong = firstMatch(text, CARD_CREDIT_STRONG);
    if (strong) return { side: "card_credit", confidence: "strong", issuerHint, matchedOn: strong };
    const weak = firstMatch(text, CARD_CREDIT_WEAK);
    if (weak && !PURCHASE_WORDS.test(text)) {
      return { side: "card_credit", confidence: "weak", issuerHint, matchedOn: weak };
    }
    return null;
  }

  if (input.amountCents >= 0) return null;
  const strong = firstMatch(text, BANK_DEBIT_STRONG);
  if (strong) return { side: "bank_debit", confidence: "strong", issuerHint, matchedOn: strong };
  const weak = firstMatch(text, BANK_DEBIT_WEAK);
  if (weak && !PURCHASE_WORDS.test(text)) {
    return { side: "bank_debit", confidence: "weak", issuerHint, matchedOn: weak };
  }
  return null;
}

export interface AccountLite {
  id: string;
  name: string;
  kind: string;
}

const GENERIC_ACCOUNT_WORDS = new Set([
  "bank", "credit", "card", "cc", "upi", "wallet", "savings", "current",
  "account", "acct", "ac", "the", "platinum", "reserve", "gold", "select",
]);

/** Exactly one card or null; two cards at one issuer with no product word is ambiguous. */
export function resolveCardAccount(
  issuerHint: string | null,
  candidates: AccountLite[],
): string | null {
  const cards = candidates.filter((a) => a.kind === "credit_card");
  if (cards.length === 0) return null;
  if (issuerHint === null) return cards.length === 1 ? cards[0]!.id : null;

  const hintWords = new Set(
    normalise(issuerHint === "american express" ? "american express amex" : issuerHint)
      .split(" ")
      .filter((w) => w.length >= 2 && !GENERIC_ACCOUNT_WORDS.has(w)),
  );
  let best: string | null = null;
  let bestScore = 0;
  let tied = false;
  for (const card of cards) {
    const words = normalise(card.name)
      .split(" ")
      .filter((w) => w.length >= 2 && !GENERIC_ACCOUNT_WORDS.has(w));
    let score = 0;
    for (const w of words) {
      if (hintWords.has(w)) score += 1;
      if (w === "amex" && hintWords.has("american")) score += 1;
    }
    if (score > bestScore) {
      best = card.id;
      bestScore = score;
      tied = false;
    } else if (score === bestScore && score > 0) {
      tied = true;
    }
  }
  if (bestScore === 0 || tied) return cards.length === 1 ? cards[0]!.id : null;
  return best;
}

export function resolveCounterpartAccount(
  signal: CardPaymentSignal,
  row: { accountId: string },
  candidates: AccountLite[],
): string | null {
  const others = candidates.filter((a) => a.id !== row.accountId);
  if (signal.side === "bank_debit") return resolveCardAccount(signal.issuerHint, others);
  const cash = others.filter((a) => a.kind !== "credit_card" && a.kind !== "loan");
  return cash.length === 1 ? cash[0]!.id : null;
}
