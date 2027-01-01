import list from "./brands.json" with { type: "json" };

/** A business people know by name. The web app, the phone app and the server all read brands.json. */
export interface Brand {
  /** Also the name of its logo file, if it has one. */
  id: string;
  name: string;
  /** What is usually bought there, as payee_rules.ts names it. A bank or a payment app has none. */
  category?: string;
  /** Other names it goes by, such as the company on a bank statement. */
  names?: string[];
  /** Its name is also an ordinary word, so it counts only when nothing else is written. */
  alone?: true;
  /** What people call it in an account's name. "HDFC" on its own may be a bank or an insurer. */
  accounts?: string[];
  logo?: true;
}

export const BRANDS = list as Brand[];

/** Lower case without accents, apostrophes or signs, so "McDonald's" and "MCDONALDS" are alike. */
export const brandWords = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f'’`]/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

interface Entry { words: string; brand: Brand; alone: boolean }

function index(names: (brand: Brand) => [string, boolean][]): Entry[] {
  const entries = BRANDS.flatMap(brand => names(brand).map(([name, alone]) => ({ words: brandWords(name), brand, alone })));
  // "State Bank of India" is not "Bank of India", so the longest name wins.
  return entries.sort((a, b) => b.words.length - a.words.length);
}
const payees = index(brand => [[brand.name, brand.alone === true], ...(brand.names ?? []).map((name): [string, boolean] => [name, false])]);
const accounts = index(brand => brand.accounts ? [brand.name, ...brand.names ?? [], ...brand.accounts].map(name => [name, false]) : []);

function find(entries: Entry[], text: string): Entry | undefined {
  const words = brandWords(text), padded = ` ${words} `;
  return words ? entries.find(entry => entry.alone ? entry.words === words : padded.includes(` ${entry.words} `)) : undefined;
}

export const brandOfPayee = (payee: string): Brand | undefined => find(payees, payee)?.brand;
export const brandOfAccount = (account: string): Brand | undefined => find(accounts, account)?.brand;

const COMPANY_WORDS = new Set(["in", "india", "pvt", "private", "ltd", "limited", "llp", "inc", "com", "www", "co", "pay", "payments", "internet", "online", "media", "systems", "services", "seller", "technologies", "technology", "solutions", "ventures", "enterprises", "sports", "r", "the"]);

/**
 * The name people know for a name a bank or a receipt prints: "Bundl Technologies Pvt Ltd" is Swiggy. A name that says
 * more than the brand, such as "Apollo Pharmacy Jayanagar", stays as it is.
 */
export function knownName(payee: string): string | null {
  const found = find(payees, payee);
  if (!found) return null;
  const { words, brand } = found, own = brandWords(brand.name);
  const rest = ` ${brandWords(payee)} `.replace(` ${words} `, " ").trim().split(" ").filter(Boolean);
  const isCompany = words.split(" ")[0] !== own.split(" ")[0] && brandWords(payee).startsWith(words);
  return isCompany || rest.every(word => COMPANY_WORDS.has(word) || /^\d+$/u.test(word)) ? brand.name : null;
}
