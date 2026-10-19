const TAG_TOKEN = /(^|\s)#(\p{L}[\p{L}\p{N}_-]*)/gu;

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
  if (tagNames.length === 0) return { notes: memo, tagNames };
  return { notes: notes.replace(/\s+/g, " ").trim(), tagNames };
}
