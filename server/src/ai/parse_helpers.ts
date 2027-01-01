export function trimOrNull(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length === 0 ? null : t;
}

export function clampConfidence(v: unknown): number {
  const n = typeof v === "number" ? v : 0.5;
  if (Number.isNaN(n)) return 0.5;
  return Math.min(1, Math.max(0, n));
}

/** Display tiers only; neither parser uses these thresholds to book money. */
const HIGH_CONFIDENCE_MIN = 0.85;
const MEDIUM_CONFIDENCE_MIN = 0.6;
export type ConfidenceLevel = "high" | "medium" | "low";

export function confidenceLevel(confidence: number): ConfidenceLevel {
  if (confidence >= HIGH_CONFIDENCE_MIN) return "high";
  if (confidence >= MEDIUM_CONFIDENCE_MIN) return "medium";
  return "low";
}

export function formatNamedRows(rows: { name: string }[] | undefined): string {
  return rows?.map((r) => JSON.stringify(r.name)).join(", ") || "(none)";
}

export function formatPayees(
  payees: { name: string; categoryId?: string | null }[] | undefined,
  categories: { id: string; name: string }[] | undefined,
): string {
  if (!payees?.length) return "(none)";
  const catById = new Map((categories ?? []).map((c) => [c.id, c.name]));
  return payees
    .slice(0, 300)
    .map((p) => `${JSON.stringify(p.name)}${p.categoryId ? `→${JSON.stringify(catById.get(p.categoryId) ?? p.categoryId)}` : ""}`)
    .join(", ");
}

export function formatAccounts(accounts: { name: string; last4: string | null }[]): string {
  return accounts.map(({ name, last4 }) => JSON.stringify(name) + (last4 ? ` (ends ${last4})` : "")).join(", ") || "(none)";
}

const MOST_RELATED = 20;
const wordsOf = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? [];

/**
 * The payees a note or receipt could mean: those that share the start of a word with it. A household knows hundreds,
 * and sending them all made up nine tenths of every request.
 */
export function relatedPayees<T extends { name: string }>(payees: T[], text: string): T[] {
  const said = wordsOf(text);
  const score = (name: string) => wordsOf(name).reduce((total, word) =>
    total + Math.max(0, ...said.map(other => word === other ? word.length : word.length > 3 && word.slice(0, 4) === other.slice(0, 4) ? 2 : 0)), 0);
  return payees.map(payee => ({ payee, points: score(payee.name) })).filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points).slice(0, MOST_RELATED).map(({ payee }) => payee);
}
