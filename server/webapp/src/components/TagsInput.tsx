import { useMemo, useState, type KeyboardEvent } from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { X } from "lucide-react";

import { useTags } from "@/api/tags";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { draftTags, sameTag, type TagDraft, tagDraft } from "@/lib/tags";

// The server's limit (server/src/limits.ts).
const TAG_MAX = 50;

/** Leaving the field changes nothing: a chip appearing then would move Save from under the pointer. */
export function TagsInput({ id, value, onChange, disabled }: {
  id: string; value: TagDraft; onChange: (draft: TagDraft) => void; disabled?: boolean;
}) {
  const known = useTags();
  const [open, setOpen] = useState(false);
  const { tags, text } = value;
  const nearLimit = text.length >= TAG_MAX - 5;

  const add = (tag: string) => onChange(tagDraft(tag.trim() && !tags.some((other) => sameTag(other, tag.trim())) ? [...tags, tag.trim()] : tags));

  const needle = text.trim().toLocaleLowerCase("en-US");
  const suggestions = useMemo(() => [...(known.data ?? [])]
    .filter(({ name }) => !draftTags(value).some((tag) => sameTag(tag, name)) && name.toLocaleLowerCase("en-US").includes(needle))
    .sort((a, b) => b.count - a.count).slice(0, 8).map(({ name }) => name), [known.data, value, needle]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Backspace" && !text && tags.length) onChange(tagDraft(tags.slice(0, -1)));
    // Enter on a highlighted suggestion belongs to the list.
    if (event.key !== "," && (event.key !== "Enter" || event.currentTarget.getAttribute("aria-activedescendant"))) return;
    if (event.key === "Enter" && !text.trim()) return;
    event.preventDefault();
    add(text);
  };

  return (
    <div className="flex flex-col gap-2">
      <Autocomplete.Root items={suggestions} filter={null} value={text} open={open && suggestions.length > 0} onOpenChange={setOpen}
        onValueChange={(next, { reason }) => (reason === "item-press" ? add(next) : onChange({ tags, text: next }))}>
        <Autocomplete.Input id={id} disabled={disabled} autoComplete="off" maxLength={TAG_MAX} onKeyDown={onKeyDown}
          placeholder="Summer trip" aria-describedby={nearLimit ? `${id}-limit` : undefined} render={<Input />} />
        <Autocomplete.Portal>
          {/* Above the field, because the buttons that save are right below it. */}
          <Autocomplete.Positioner side="top" sideOffset={4} className="isolate z-overlay">
            <Autocomplete.Popup className="w-(--anchor-width) rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
              <Autocomplete.List aria-label="Tag suggestions" className="max-h-[min(16rem,var(--available-height))] overflow-y-auto overscroll-contain">
                {(name: string) => <Autocomplete.Item key={name} value={name}
                  className="truncate rounded-md px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground">
                  {name}
                </Autocomplete.Item>}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
      {nearLimit ? <p id={`${id}-limit`} role="status" className="text-xs text-muted-foreground tabular-nums">Up to {TAG_MAX} characters ({text.length}/{TAG_MAX}).</p> : null}
      {tags.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Tags">
          {tags.map((tag) => (
            <li key={tag} className="min-w-0">
              <Badge variant="secondary" className="max-w-full" render={<button type="button" disabled={disabled} aria-label={`Remove ${tag}`}
                onClick={() => onChange({ tags: tags.filter((other) => other !== tag), text })} />}>
                <span className="truncate">{tag}</span><X aria-hidden />
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
