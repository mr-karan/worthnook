import { matchUnique } from "./name_matching.ts";
import { brandOfPayee } from "../merchants/brands.ts";

/** What a shop's name says it sells. brands.json knows the shops whose names do not. */
const WORDS: ReadonlyArray<[category: string, pattern: RegExp]> = [
  ["Groceries", /\b(?:supermarket|super\s*bazaar|hypermarket|grocer\w*|kirana|provisions?|vegetables?|fruits?|dairy|milk\s+parlour)\b/iu],
  ["Eating out", /\b(?:restaurant|dhaba|caf[eé]|coffee|pizza|biryani|bbq|bakery|bakers|sweets|tiffins?|darshini|food\s*court|eating\s*out|juice|ice\s*cream)\b/iu],
  ["Transport", /\b(?:metro|railways?|toll|fastag|parking|taxi|cabs?|auto\s*rickshaw|ksrtc|dmrc|bmrc)\b/iu],
  ["Fuel", /\b(?:petrol|diesel|fuels?|filling\s+station|service\s+station|petroleum|gas\s+station)\b/iu],
  ["Entertainment", /\b(?:cinemas?|movies?|multiplex|theatre)\b/iu],
  ["Health", /\b(?:pharma|pharmacy|pharmacist|chemists?|medicals?|medicos?|clinic|hospital|doctor|dr|dental|dentist|opticals?|opticians?|diagnostics?|path\s*labs?)\b/iu],
  ["Fitness", /\b(?:gym|fitness|yoga)\b/iu],
  ["Internet & phone", /\b(?:broadband|fibernet|recharge)\b/iu],
  ["Electricity", /\belectricity\b/iu],
  ["Utilities", /\b(?:water\s*bill|gas\s*(?:bill|agency|service)|lpg|jal\s*board)\b/iu],
  ["Education", /\b(?:school|college|university|academy|tuitions?)\b/iu],
  ["Travel", /\b(?:resorts?|hostel|airlines?|airways|tours?\s+(?:and|&)\s+travels?)\b/iu],
  ["Insurance", /\b(?:insurance|assurance)\b/iu],
  ["Income", /\b(?:salary|interest|dividend)\b/iu],
];

/** What people call these in their own budget. Only the first name that fits a single category of theirs is used. */
const CALLED: Record<string, RegExp> = {
  "Groceries": /grocer|supermarket|kirana/iu,
  "Eating out": /\beat|dining|restaurant|takeaway|\bfood\b/iu,
  "Transport": /transport|commut|\bcabs?\b|taxi|rides?\b/iu,
  "Fuel": /fuel|petrol|diesel/iu,
  "Travel": /travel|vacation|holiday|\btrips?\b/iu,
  "Shopping": /shopping|cloth/iu,
  "Entertainment": /entertain|movie|\bfun\b/iu,
  "Subscriptions": /subscription|streaming/iu,
  "Health": /health|medic|doctor|pharma/iu,
  "Fitness": /fitness|gym|sport/iu,
  "Electricity": /electric|utilit|power/iu,
  "Utilities": /utilit|\bgas\b|\bwater\b/iu,
  "Internet & phone": /internet|phone|mobile|broadband|wi-?fi/iu,
  "Insurance": /insurance/iu,
  "Investing": /invest|mutual fund|stocks?\b/iu,
  "Education": /educat|school|course|learning/iu,
  "Home services": /household help|home services|domestic help/iu,
  "Rent": /\brent\b/iu,
  "Taxes & government": /\btax/iu,
  "Donations": /donat|charit|giving/iu,
};
/** A household without the narrower category usually files it under the wider one. */
const WIDER: Record<string, string> = { "Fuel": "Transport", "Subscriptions": "Entertainment", "Fitness": "Health" };

/** What is usually bought there. A household may not have a category of that name: see categoryCalled. */
export function staticCategoryForPayee(payee: unknown): string | null {
  if (typeof payee !== "string" || !payee.trim()) return null;
  return brandOfPayee(payee)?.category ?? WORDS.find(([, pattern]) => pattern.test(payee))?.[0] ?? null;
}

/** The household's own category for one of those names, or null if none or several could be it. */
export function categoryCalled(usual: string | null, categories: { id: string; name: string; isIncome?: boolean }[]): string | null {
  for (let name = usual; name; name = WIDER[name] ?? null) {
    const exact = matchUnique(name, categories);
    if (exact) return exact;
    const pattern = CALLED[name];
    const named = pattern ? categories.filter(category => !category.isIncome && pattern.test(category.name)) : [];
    if (named.length === 1) return named[0]!.id;
    if (named.length) return null;
  }
  return null;
}

/** Every name brands.json may use as a category. */
export const USUAL_CATEGORIES: ReadonlySet<string> = new Set(Object.keys(CALLED));
