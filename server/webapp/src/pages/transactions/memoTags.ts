// Input parsing only: a memo's `#name` tokens name tags. Nothing here writes.

/** A token starts with a letter, so "invoice #123" stays memo text. */
const TAG_TOKEN = /(^|\s)#(\p{L}[\p{L}\p{N}_-]*)/gu;

/** Splits `#name` tokens out of a memo. Names are unique ignoring case, in typed order. */
export function splitMemoTags(memo: string): { notes: string; tagNames: string[] } {
  const seen = new Set<string>();
  const tagNames: string[] = [];
  const notes = memo.replace(TAG_TOKEN, (_token, lead: string, name: string) => {
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tagNames.push(name);
    }
    return lead;
  });
  // A memo with no token is left exactly as typed.
  if (tagNames.length === 0) return { notes: memo, tagNames };
  return { notes: notes.replace(/\s+/g, " ").trim(), tagNames };
}
