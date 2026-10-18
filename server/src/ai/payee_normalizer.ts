export interface PayeeNormalization {
  payee: string | null;
  /** True when the payee was one of the household members' own names. */
  isSelf: boolean;
}

// Banks truncate merchant names ("Amazon Pay In R"); match the shape the bank emits.
const MERCHANT_ALIASES: ReadonlyArray<{ pattern: RegExp; merchant: string }> = [
  { pattern: /^amazon\s*pay(\s+in(dia)?(\s+r.*)?)?$/i, merchant: "Amazon Pay" },
  { pattern: /^amazon\s+seller\s+ser.*$/i, merchant: "Amazon" },
  { pattern: /^amazon\s+in(dia)?$/i, merchant: "Amazon" },
  { pattern: /^google\s+in(dia)?\s+dig.*$/i, merchant: "Google Play" },
  { pattern: /^swiggy\s+(limited|ltd|in.*)$/i, merchant: "Swiggy" },
  { pattern: /^zomato\s+(limited|ltd|med.*|in.*)$/i, merchant: "Zomato" },
  { pattern: /^blink\s*commerce.*$/i, merchant: "Blinkit" },
  { pattern: /^flipkart\s+(internet|in.*|pay.*)$/i, merchant: "Flipkart" },
  { pattern: /^uber\s+in(dia)?(\s+sys.*)?$/i, merchant: "Uber" },
  { pattern: /^ani\s+technologies.*$/i, merchant: "Ola" },
  { pattern: /^bundl\s+technologies.*$/i, merchant: "Swiggy" },
  { pattern: /^ppsl\s+transpo.*$/i, merchant: "Paytm Transport" },
];

export function normalizePayee(
  payee: string | null,
  ownerNames: readonly string[],
): PayeeNormalization {
  if (payee == null) return { payee: null, isSelf: false };
  const trimmed = payee.trim();
  if (trimmed.length === 0) return { payee: null, isSelf: false };
  if (ownerNames.some((name) => sameName(name, trimmed))) {
    return { payee: null, isSelf: true };
  }
  const alias = MERCHANT_ALIASES.find((a) => a.pattern.test(trimmed));
  return { payee: alias ? alias.merchant : trimmed, isSelf: false };
}

function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, " ").trim();
  const x = norm(a);
  const y = norm(b);
  return x.length > 0 && x === y;
}
