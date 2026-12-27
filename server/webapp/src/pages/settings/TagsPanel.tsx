import { useState, type FormEvent } from "react";

import { type Tag, useDeleteTag, useRenameTag, useTags } from "@/api/tags";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { sameTag } from "@/lib/tags";
import { useUndo } from "@/undo/UndoProvider";
import { AccessRow } from "./AccessPanel";

const transactions = (count: number) => `${count} ${count === 1 ? "transaction" : "transactions"}`;

export function TagsPanel() {
  const { data } = useTags();
  if (!data?.length) return null;
  return (
    <Card aria-labelledby="tags-heading">
      <CardHeader><CardTitle><h2 id="tags-heading">Tags</h2></CardTitle></CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">{data.map((tag) => <TagRow key={tag.name} tag={tag} others={data} />)}</CardContent>
    </Card>
  );
}

function TagRow({ tag, others }: { tag: Tag; others: Tag[] }) {
  const [name, setName] = useState<string | null>(null);
  const rename = useRenameTag();
  const remove = useDeleteTag();
  const { trackChange } = useUndo();
  const busy = rename.isPending || remove.isPending;
  const error = rename.error ?? remove.error;
  const merges = name !== null && others.find((other) => other.name !== tag.name && sameTag(other.name, name.trim()));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name?.trim()) return;
    if (name.trim() === tag.name) return setName(null);
    rename.mutate({ tag: tag.name, name: name.trim() }, { onSuccess: (saved) => {
      setName(null);
      if (saved.changeId !== null) trackChange({ changeId: saved.changeId, label: merges ? `${tag.name} merged into ${saved.tag}` : `${tag.name} renamed to ${saved.tag}` });
    } });
  };

  return <>
    {name === null ? (
      <AccessRow title={tag.name} detail={transactions(tag.count)}>
        <Button variant="ghost" size="sm" disabled={busy} aria-label={`Rename ${tag.name}`} onClick={() => { remove.reset(); setName(tag.name); }}>Rename</Button>
        <Button variant="ghost" size="sm" className="text-destructive" disabled={busy} aria-label={`Delete ${tag.name}`} onClick={() => {
          rename.reset();
          remove.mutate(tag.name, { onSuccess: ({ changeId, changedCount }) => {
            if (changeId !== null) trackChange({ changeId, label: `${tag.name} removed from ${transactions(changedCount)}` });
          } });
        }}>{remove.isPending ? "Deleting…" : "Delete"}</Button>
      </AccessRow>
    ) : (
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-be pbe-3">
        <Input autoFocus aria-label={`New name for ${tag.name}`} className="min-w-0 flex-[1_1_13rem]" maxLength={50} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { rename.reset(); setName(null); }}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy || !name.trim()}>{merges ? `Merge into ${merges.name}` : "Save"}</Button>
      </form>
    )}
    {error ? <FieldError role="alert">{error.message}</FieldError> : null}
  </>;
}
