import { useState } from "react";

import {
  useCreateCategory,
  useCreateCategoryGroup,
  useDeleteCategory,
  useDeleteCategoryGroup,
  useUpdateCategory,
  useUpdateCategoryGroup,
} from "@/api/categories";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import type { CategoryGroup } from "@/lib/types";

/** What the dialog edits: a new or existing group, or a new or existing category. */
export type CategoryEdit =
  | { kind: "group"; group: CategoryGroup | null }
  | { kind: "category"; groupId: string; category: { id: string; name: string } | null };

export function CategoryEditor({ edit, groups, onClose }: { edit: CategoryEdit; groups: CategoryGroup[]; onClose: () => void }) {
  const existing = edit.kind === "group" ? edit.group : edit.category;
  const [name, setName] = useState(existing?.name ?? "");
  const [groupId, setGroupId] = useState(edit.kind === "category" ? edit.groupId : "");
  const group = edit.kind === "group" ? edit.group : null;
  const [type, setType] = useState(group?.isIncome ? "income" : group?.isInvesting ? "investing" : "spending");
  const [error, setError] = useState<string | null>(null);
  const createGroup = useCreateCategoryGroup();
  const updateGroup = useUpdateCategoryGroup();
  const deleteGroup = useDeleteCategoryGroup();
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  const deleteCategory = useDeleteCategory();
  const busy = [createGroup, updateGroup, deleteGroup, createCategory, updateCategory, deleteCategory].some((m) => m.isPending);
  const noun = edit.kind === "group" ? "group" : "category";

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : "Could not save. Try again.");
  const done = (title: string) => {
    toast.add({ title, type: "success" });
    onClose();
  };

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) return setError(`Name the ${noun}.`);
    setError(null);
    if (edit.kind === "group") {
      const fields = { name: trimmed, isIncome: type === "income", isInvesting: type === "investing" };
      if (edit.group) updateGroup.mutate({ id: edit.group.id, ...fields }, { onSuccess: () => done("Group saved."), onError: fail });
      else createGroup.mutate({ ...fields, sortOrder: groups.length }, { onSuccess: () => done(`Added ${trimmed}.`), onError: fail });
    } else if (edit.category) {
      updateCategory.mutate({ id: edit.category.id, name: trimmed, groupId }, { onSuccess: () => done("Category saved."), onError: fail });
    } else {
      createCategory.mutate({ name: trimmed, groupId }, { onSuccess: () => done(`Added ${trimmed}.`), onError: fail });
    }
  };

  const remove = () => {
    if (edit.kind === "group" && edit.group) deleteGroup.mutate(edit.group.id, { onSuccess: () => done("Group deleted."), onError: fail });
    if (edit.kind === "category" && edit.category) deleteCategory.mutate(edit.category.id, { onSuccess: () => done("Category deleted."), onError: fail });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{existing ? `Edit ${noun}` : `Add ${noun}`}</DialogTitle>
          <DialogDescription>
            {edit.kind === "group"
              ? "Groups hold related categories, such as Bills or Everyday."
              : existing
                ? "Deleting a category leaves its transactions uncategorised."
                : "A category is an envelope you assign money to."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); save(); }}>
          <FieldGroup>
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="category-edit-name">Name</FieldLabel>
              <Input id="category-edit-name" autoFocus value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
              {error ? <FieldError>{error}</FieldError> : null}
            </Field>
            {edit.kind === "category" ? (
              <Field>
                <FieldLabel htmlFor="category-edit-group">Group</FieldLabel>
                <NativeSelect id="category-edit-group" value={groupId} disabled={busy} onChange={(event) => setGroupId(event.target.value)}>
                  {groups.map((group) => <NativeSelectOption key={group.id} value={group.id}>{group.name}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
            ) : (
              <Field>
                <FieldLabel htmlFor="group-type">Group type</FieldLabel>
                <NativeSelect id="group-type" value={type} disabled={busy} onChange={event => setType(event.target.value)}>
                  <NativeSelectOption value="spending">Spending</NativeSelectOption>
                  <NativeSelectOption value="income">Income</NativeSelectOption>
                  <NativeSelectOption value="investing">Investing</NativeSelectOption>
                </NativeSelect>
                <p className="text-sm text-muted-foreground">
                  {type === "income" && "Income groups stay out of the spending plan."}
                  {type === "spending" && "Payments count toward spending. Money back counts as a refund."}
                  {type === "investing" && "Past and future contributions appear under Invested. Your budget stays the same."}
                </p>
              </Field>
            )}
          </FieldGroup>
          <DialogFooter className="mt-6 flex-row items-center justify-between sm:justify-between">
            {existing ? (
              <Button type="button" variant="ghost" className="text-destructive" disabled={busy} onClick={remove}>Delete</Button>
            ) : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
