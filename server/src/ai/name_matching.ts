/** Never the first of several matches: a hint like "hdfc" landing on the wrong account misbooks the spend. */
export function matchUnique(
  raw: unknown,
  rows: { id: string; name: string }[],
): string | null {
  if (typeof raw !== "string") return null;
  const hint = raw.trim().toLowerCase();
  if (hint.length === 0 || rows.length === 0) return null;
  const exact = rows.filter((r) => r.name.toLowerCase() === hint);
  if (exact.length === 1) return exact[0]?.id ?? null;
  if (exact.length > 1) return null;
  const fuzzy = rows.filter((r) => {
    const n = r.name.toLowerCase();
    return n.includes(hint) || hint.includes(n);
  });
  return fuzzy.length === 1 ? fuzzy[0]?.id ?? null : null;
}
