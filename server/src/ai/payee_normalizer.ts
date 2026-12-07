// Billing names ("Bundl Technologies", "Amazon Pay In R") read as the merchant people know.
const MERCHANT_ALIASES: ReadonlyArray<{ pattern: RegExp; merchant: string }> = [
  { pattern: /^amazon\s*pay(\s+in(dia)?(\s+r.*)?)?$/i, merchant: "Amazon Pay" },
  { pattern: /^amazon\s+seller\s+ser.*$/i, merchant: "Amazon" },
  { pattern: /^amazon\s+in(dia)?$/i, merchant: "Amazon" },
  { pattern: /^google\s+in(dia)?\s+dig.*$/i, merchant: "Google Play" },
  { pattern: /^swiggy\s+(limited|ltd|in(dia)?)(\s.*)?$/i, merchant: "Swiggy" },
  { pattern: /^zomato\s+(limited|ltd|med.*|in(dia)?)(\s.*)?$/i, merchant: "Zomato" },
  { pattern: /^blink\s*commerce.*$/i, merchant: "Blinkit" },
  { pattern: /^flipkart\s+(internet|in(dia)?|pay.*)(\s.*)?$/i, merchant: "Flipkart" },
  { pattern: /^uber\s+in(dia)?(\s+sys.*)?$/i, merchant: "Uber" },
  { pattern: /^ani\s+technologies.*$/i, merchant: "Ola" },
  { pattern: /^bundl\s+technologies.*$/i, merchant: "Swiggy" },
  { pattern: /^ppsl\s+transpo.*$/i, merchant: "Paytm Transport" },
];

export function normalizePayee(payee: string | null): string | null {
  const trimmed = payee?.trim();
  if (!trimmed) return null;
  return MERCHANT_ALIASES.find((a) => a.pattern.test(trimmed))?.merchant ?? trimmed;
}
