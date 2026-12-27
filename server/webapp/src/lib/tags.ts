/** The server matches tags whatever their case, so the same comparison finds one already typed or already there. */
export const sameTag = (a: string, b: string) => a.toLocaleLowerCase("en-US") === b.toLocaleLowerCase("en-US");

/** Whether two lists name the same tags, in any order or case. */
export function sameTags(a: string[], b: string[]) {
  const set = (tags: string[]) => JSON.stringify([...new Set(tags.map((tag) => tag.trim().toLocaleLowerCase("en-US")))].sort());
  return set(a) === set(b);
}

/** A form's tags, and the text still being typed. They change together, so resetting one never misreads the other. */
export interface TagDraft { tags: string[]; text: string }
export const tagDraft = (tags: string[] = []): TagDraft => ({ tags, text: "" });
/** What saving means: a tag that was not confirmed with Enter counts too. */
export const draftTags = ({ tags, text }: TagDraft) => (text.trim() ? [...tags, text.trim()] : tags);
