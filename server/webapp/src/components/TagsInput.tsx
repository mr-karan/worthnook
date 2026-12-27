import { useMemo, useState, type KeyboardEvent } from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { X } from "lucide-react";

import { useTags } from "@/api/tags";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { sameTag } from "@/lib/tags";

// The server's limit (server/src/limits.ts).
const TAG_MAX = 50;

/** `value` holds the text still being typed as its last tag, so saving never drops one that was not confirmed with Enter.
 * Leaving the field changes nothing: a chip appearing then would move Save from under the pointer. */
export function TagsInput({ id, value, onChange, disabled }: {
  id: string; value: string[]; onChange: (tags: string[]) => void; disabled?: boolean;
}) {
  const known = useTags();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const chips = text.trim() ? value.slice(0, -1) : value;
  const has = (tag: string) => chips.some((chip) => sameTag(chip, tag));

  const type = (next: string) => { setText(next); onChange(next.trim() ? [...chips, next.trim()] : chips); };
  const add = (tag: string) => {
    setText("");
    onChange(tag.trim() && !has(tag.trim()) ? [...chips, tag.trim()] : chips);
  };

  const needle = text.trim().toLocaleLowerCase("en-US");
  const suggestions = useMemo(() => [...(known.data ?? [])]
    .filter(({ name }) => !value.some((tag) => sameTag(tag, name)) && name.toLocaleLowerCase("en-US").includes(needle))
    .sort((a, b) => b.count - a.count).slice(0, 8).map(({ name }) => name), [known.data, value, needle]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Backspace" && !text && chips.length) onChange(chips.slice(0, -1));
    // Enter on a highlighted suggestion belongs to the list.
    if (event.key !== "," && (event.key !== "Enter" || event.currentTarget.getAttribute("aria-activedescendant"))) return;
    if (event.key === "Enter" && !text.trim()) return;
    event.preventDefault();
    add(text);
  };

  return (
    <div className="flex flex-col gap-2">
      <Autocomplete.Root items={suggestions} filter={null} value={text} open={open && suggestions.length > 0} onOpenChange={setOpen}
        onValueChange={(next, { reason }) => (reason === "item-press" ? add(next) : type(next))}>
        <Autocomplete.Input id={id} disabled={disabled} autoComplete="off" maxLength={TAG_MAX} onKeyDown={onKeyDown}
          placeholder="Goa trip" render={<Input />} />
        <Autocomplete.Portal>
          {/* Above the field, because the buttons that save are right below it. */}
          <Autocomplete.Positioner side="top" sideOffset={4} className="isolate z-50 outline-none">
            <Autocomplete.Popup className="w-(--anchor-width) rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
              <Autocomplete.List aria-label="Tag suggestions" className="max-h-64 overflow-y-auto">
                {(name: string) => <Autocomplete.Item key={name} value={name}
                  className="truncate rounded-md px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground">
                  {name}
                </Autocomplete.Item>}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
      {chips.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Tags">
          {chips.map((tag) => (
            <li key={tag} className="min-w-0">
              <Badge variant="secondary" className="max-w-full" render={<button type="button" disabled={disabled} aria-label={`Remove ${tag}`}
                onClick={() => onChange(value.filter((other) => other !== tag))} />}>
                <span className="truncate">{tag}</span><X aria-hidden />
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
