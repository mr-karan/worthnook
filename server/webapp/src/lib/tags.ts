/** The server matches tags whatever their case, so the same comparison finds one already typed or already there. */
export const sameTag = (a: string, b: string) => a.toLocaleLowerCase("en-US") === b.toLocaleLowerCase("en-US");

/** Whether two lists name the same tags, in any order or case. */
export function sameTags(a: string[], b: string[]) {
  const set = (tags: string[]) => JSON.stringify([...new Set(tags.map((tag) => tag.trim().toLocaleLowerCase("en-US")))].sort());
  return set(a) === set(b);
}
