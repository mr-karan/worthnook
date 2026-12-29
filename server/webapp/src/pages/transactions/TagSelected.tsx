import { useState } from "react";

import { useBulkTag, useTagMatching } from "@/api/transactions";
import { TagsInput } from "@/components/TagsInput";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import { useBulkDone } from "@/undo/useBulkDone";
import { draftTags, tagDraft } from "@/lib/tags";
import { useUndo } from "@/undo/UndoProvider";

const transactions = (count: number) => `${count} ${count === 1 ? "transaction" : "transactions"}`;

/**
 * Adds tags to the selected transactions, or removes them. `onDone` gets the ones the server did not confirm.
 * `matching` replaces `ids` with everything a search lists, loaded or not.
 */
export function TagSelected({ ids, matching, onDone }: { ids: string[]; matching: { search: string; count: number } | null; onDone: (failed: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(tagDraft);
  const [error, setError] = useState<string | null>(null);
  const bulk = useBulkTag();
  const all = useTagMatching();
  const saving = bulk.isPending || all.isPending;
  const { trackChange } = useUndo();
  const bulkDone = useBulkDone();
  const tags = draftTags(draft);
  const save = (key: "addTags" | "removeTags") => {
    const done = key === "addTags" ? `Added ${tags.join(", ")} to` : `Removed ${tags.join(", ")} from`;
    setError(null);
    if (matching) {
      all.mutate({ ...matching, [key]: tags }, {
        onSuccess: ({ changedCount, changeId }) => {
          onDone([]);
          if (changeId === null) toast.add({ title: "Nothing to change", type: "success" });
          else trackChange({ changeId, label: `${done} ${transactions(changedCount)}` });
        },
        onError: (reason) => setError(reason.message),
      });
      return;
    }
    bulk.mutate({ ids, [key]: tags }, {
      onSuccess: ({ failed, reason, changeIds }) => {
        const saved = ids.length - failed.length;
        onDone(failed);
        // What did not save stays selected, with the reason in view.
        if (failed.length) return setError(saved ? `${done} ${saved} of ${transactions(ids.length)}. ${reason}` : reason);
        bulkDone(`${done} ${transactions(saved)}`, changeIds);
        setOpen(false);
      },
    });
  };
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) { setDraft(tagDraft()); setError(null); } }}>
      <PopoverTrigger disabled={saving} render={<Button type="button" size="sm" variant="outline" />}>Tag</PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (tags.length) save("addTags"); }}>
          <Field>
            <FieldLabel htmlFor="tag-selected">Tags</FieldLabel>
            <TagsInput id="tag-selected" value={draft} onChange={(next) => { setError(null); setDraft(next); }} disabled={saving} />
            {error ? <FieldError>{error}</FieldError> : null}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={!tags.length || saving} onClick={() => save("removeTags")}>Remove{matching ? ` from ${matching.count}` : ""}</Button>
            <Button type="submit" size="sm" disabled={!tags.length || saving}>Add{matching ? ` to ${matching.count}` : ""}</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
