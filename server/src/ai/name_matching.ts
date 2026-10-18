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

export interface GroundedCategory {
  categoryId: string;
  categoryHint: string;
}

/** A learned mapping is not proof its category still exists, so it is grounded against the current list. */
export function learnedCategory(
  payeeName: string | null,
  payees: { name: string; categoryId?: string | null }[] | undefined,
  categories: { id: string; name: string }[],
): GroundedCategory | null {
  if (!payeeName || !payees?.length) return null;
  const hint = payeeName.trim().toLowerCase();
  if (!hint) return null;
  const matches = payees.filter((p) => p.name.trim().toLowerCase() === hint);
  if (matches.length === 0) return null;
  const distinctIds = new Set(
    matches.map((p) => p.categoryId).filter((id): id is string => Boolean(id)),
  );
  if (distinctIds.size !== 1) return null; 
  const category = categories.find((c) => c.id === [...distinctIds][0]);
  if (!category) return null; 
  return { categoryId: category.id, categoryHint: category.name };
}

/** The learned mapping outranks `hint`; a resolved id always returns its own current name so the two fields agree. */
export function resolveGroundedCategory(
  hint: string | null,
  payeeName: string | null,
  payees: { name: string; categoryId?: string | null }[] | undefined,
  categories: { id: string; name: string }[],
): { categoryId: string | null; categoryHint: string | null } {
  const learned = learnedCategory(payeeName, payees, categories);
  if (learned) return learned;
  const categoryId = matchUnique(hint, categories);
  const category = categories.find((c) => c.id === categoryId);
  if (category) {
    return { categoryId: category.id, categoryHint: category.name };
  }
  return { categoryId: null, categoryHint: hint };
}
