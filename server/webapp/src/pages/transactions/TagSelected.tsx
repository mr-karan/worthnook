import { useState } from "react";

import { useBulkTag } from "@/api/transactions";
import { TagsInput } from "@/components/TagsInput";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";

const transactions = (count: number) => `${count} ${count === 1 ? "transaction" : "transactions"}`;

/** Adds tags to the selected transactions, or removes them. `onDone` gets the ones the server did not confirm. */
export function TagSelected({ ids, onDone }: { ids: string[]; onDone: (failed: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const bulk = useBulkTag();
  const save = (key: "addTags" | "removeTags") => bulk.mutate({ ids, [key]: tags }, {
    onSuccess: (failed) => {
      const saved = ids.length - failed.length;
      toast.add(failed.length
        ? { title: `Tagged ${saved} of ${ids.length} transactions. Retry the remaining selection.`, type: "error" }
        : { title: `${key === "addTags" ? "Added" : "Removed"} ${tags.join(", ")} ${key === "addTags" ? "to" : "from"} ${transactions(saved)}`, type: "success" });
      setOpen(false);
      onDone(failed);
    },
  });
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) setTags([]); }}>
      <PopoverTrigger disabled={bulk.isPending} render={<Button type="button" size="sm" variant="outline" />}>Tag</PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (tags.length) save("addTags"); }}>
          <Field>
            <FieldLabel htmlFor="tag-selected">Tags</FieldLabel>
            <TagsInput id="tag-selected" value={tags} onChange={setTags} disabled={bulk.isPending} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={!tags.length || bulk.isPending} onClick={() => save("removeTags")}>Remove</Button>
            <Button type="submit" size="sm" disabled={!tags.length || bulk.isPending}>Add</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
