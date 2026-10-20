// The one card-charge classifier: issuer narration on a card row, read for EMI bookings and the cost of credit.

export const CARD_COST_KINDS = ["interest", "late_fee", "forex", "annual_fee", "processing_fee", "gst"] as const;
export type CardCostKind = typeof CARD_COST_KINDS[number];
export type CardChargeKind = CardCostKind | "emi_conversion" | "emi_principal";

/** Category names the dictionary step resolves to, matched like a merchant dictionary hit. */
export const CARD_EMI_CATEGORY = "Card EMI";
export const CARD_FEES_CATEGORY = "Fees";

/** Paying a tax with the card is a purchase, not a charge the issuer levied. */
const TAX_PAYMENT = /\b(payment|challan|cbic|gstn portal)\b/;

/** First match wins: GST rows name the fee they tax, and EMI interest rows name the EMI. */
const CHARGE_RULES: Array<[CardChargeKind, RegExp]> = [
  ["gst", /\b[cis]?gst\b|\bgoods and services tax\b/],
  ["emi_principal", /\b(emi|instal+ments?)\b.*\bprin(cipal)?\b/],
  ["processing_fee", /\bproc(essi)?n?g\b.*\b(fee|fees|charges?)\b/],
  ["late_fee", /\blate\b.*\b(fee|fees|charges?)\b|\blpf\b/],
  ["annual_fee", /\b(annual|membership|renewal|joining)\b.*\b(fee|fees|charges?)\b/],
  ["forex", /\bmark ?up\b|\bdcc\b|\bforeign currency\b.*\b(fee|fees|charges?)\b|\b(fcy|forex|cross currency)\b.*\b(fee|fees|charges?)\b/],
  ["interest", /\bfinance charges?\b|\binterest\b|\bemi int\b|\bfin chg\b/],
];

/** A credit that names an EMI or instalment and nothing above is the purchase moving onto the EMI plan. */
const EMI_WORDING = /\b(emi|instal+ments?)\b/;

function normalise(...values: Array<string | null | undefined>): string {
  return values
    .filter((v): v is string => Boolean(v))
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Card accounts only; a fee and its reversal classify alike, so the sign nets them. */
export function classifyCardCharge(input: {
  payeeName: string | null;
  notes: string | null;
  amountCents: number;
  accountKind: string;
}): CardChargeKind | null {
  if (input.accountKind !== "credit_card" || input.amountCents === 0) return null;
  const text = normalise(input.payeeName, input.notes);
  if (!text) return null;
  for (const [kind, pattern] of CHARGE_RULES) {
    if (!pattern.test(text)) continue;
    if (kind === "gst" && TAX_PAYMENT.test(text)) return null;
    return kind;
  }
  return input.amountCents > 0 && EMI_WORDING.test(text) ? "emi_conversion" : null;
}

export function isCardCostKind(kind: CardChargeKind | null): kind is CardCostKind {
  return kind !== null && (CARD_COST_KINDS as readonly string[]).includes(kind);
}

export function cardChargeCategoryName(kind: CardChargeKind | null): string | null {
  if (kind === null) return null;
  return kind === "emi_conversion" || kind === "emi_principal" ? CARD_EMI_CATEGORY : CARD_FEES_CATEGORY;
}
