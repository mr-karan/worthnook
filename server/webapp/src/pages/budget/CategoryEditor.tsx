import { useState } from "react";

import {
  useCreateCategory,
  useCreateCategoryGroup,
  useDeleteCategory,
  useDeleteCategoryGroup,
  usePreviewDeleteCategory,
  type DeletionEffect,
  useUpdateCategory,
  useUpdateCategoryGroup,
} from "@/api/categories";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import { useFirstInvalid } from "@/lib/keepFocus";
import { fmtCents } from "@/lib/money";
import type { CategoryGroup } from "@/lib/types";
import { useUndo } from "@/undo/UndoProvider";

/** What the dialog edits: a new or existing group, or a new or existing category. */
export type CategoryEdit =
  | { kind: "group"; group: CategoryGroup | null }
  | { kind: "category"; groupId: string; category: { id: string; name: string; hidden?: boolean } | null };

const counted = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`;

/** What goes with a deleted category, from the server's trial run. Null when nothing does. */
function deletionLoss({ before, after, rows, rowCounts }: DeletionEffect): string[] | null {
  const entries = rowCounts.transactions ?? 0;
  const bills = rowCounts.recurrences ?? 0;
  const targets = rowCounts.category_targets ?? 0;
  // Each month ever planned has a row, and most of a tidied category's are zero.
  const assigned = (rowCounts.budgets ?? 0) > 0 && (rows.length >= 100 || rows.some(row => row.table === "budgets" && row.before?.assignedCents !== 0));
  if (!entries && !bills && !targets && !assigned) return null;
  const loose = [entries && counted(entries, "transaction", "transactions"), bills && counted(bills, "bill", "bills")].filter(Boolean).join(" and ");
  const plan = [assigned && "assigned amounts", targets && "target"].filter(Boolean).join(" and ");
  return [
    loose && `${loose} will have no category.`,
    plan && `Its ${plan} will be removed.`,
    before.readyToAssign !== after.readyToAssign && `Ready to Assign goes from ${fmtCents(before.readyToAssign)} to ${fmtCents(after.readyToAssign)}.`,
  ].filter(line => typeof line === "string" && line !== "") as string[];
}

export function CategoryEditor({ edit, month, groups, onGroupCreated, onClose }: { edit: CategoryEdit; month: string; groups: CategoryGroup[]; onGroupCreated: (id: string) => void; onClose: () => void }) {
  const existing = edit.kind === "group" ? edit.group : edit.category;
  const [name, setName] = useState(existing?.name ?? "");
  const [groupId, setGroupId] = useState(edit.kind === "category" ? edit.groupId : "");
  const group = edit.kind === "group" ? edit.group : null;
  const [type, setType] = useState(group?.isIncome ? "income" : group?.isInvesting ? "investing" : "spending");
  // Assigned money can't move into income, so an existing category stays with its own kind of group.
  const income = edit.kind === "category" && !!groups.find((item) => item.id === groupId)?.isIncome;
  const choices = edit.kind === "category" && edit.category ? groups.filter((item) => item.isIncome === income) : groups;
  const [error, setError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [loss, setLoss] = useState<string[] | null>(null);
  const { trackChange } = useUndo();
  const createGroup = useCreateCategoryGroup();
  const updateGroup = useUpdateCategoryGroup();
  const deleteGroup = useDeleteCategoryGroup();
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  const deleteCategory = useDeleteCategory();
  const previewDelete = usePreviewDeleteCategory();
  const busy = [createGroup, updateGroup, deleteGroup, createCategory, updateCategory, deleteCategory, previewDelete].some((m) => m.isPending);
  const noun = edit.kind === "group" ? "group" : "category";

  const { form, focusInvalid } = useFirstInvalid();
  const refuse = (message: string) => {
    setError(message);
    focusInvalid();
  };
  const fail = (err: unknown) => refuse(err instanceof Error ? err.message : "Could not save. Try again.");
  const done = (title: string) => {
    toast.add({ title, type: "success" });
    onClose();
  };

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) return refuse(`Name the ${noun}.`);
    const same = (other: string) => other.trim().toLowerCase() === trimmed.toLowerCase();
    if (edit.kind === "group" && groups.some((other) => other.id !== edit.group?.id && same(other.name))) return refuse(`You already have a group named ${trimmed}.`);
    setError(null);
    if (edit.kind === "group") {
      const fields = { name: trimmed, isIncome: type === "income", isInvesting: type === "investing" };
      if (edit.group) updateGroup.mutate({ id: edit.group.id, ...fields }, { onSuccess: () => done("Group saved."), onError: fail });
      else createGroup.mutate({ ...fields, sortOrder: groups.length }, { onSuccess: ({ group }) => { onGroupCreated(group.id); done(`Added ${trimmed}.`); }, onError: fail });
    } else if (edit.category) {
      updateCategory.mutate({ id: edit.category.id, name: trimmed, groupId }, { onSuccess: () => done("Category saved."), onError: fail });
    } else {
      createCategory.mutate({ name: trimmed, groupId }, { onSuccess: () => done(`Added ${trimmed}.`), onError: fail });
    }
  };

  const deleted = (name: string) => ({ changeId }: { changeId: number | null }) => {
    if (changeId === null) return done(`${name} deleted`);
    trackChange({ changeId, label: `${name} deleted` });
    onClose();
  };

  const setHidden = (category: { id: string; name: string }, hidden: boolean) => {
    setDeleteError(null);
    updateCategory.mutate({ id: category.id, hidden }, {
      onSuccess: ({ changeId }) => {
        const label = hidden ? `${category.name} hidden` : `${category.name} shown again`;
        if (changeId === null) return done(label);
        trackChange({ changeId, label });
        onClose();
      },
      onError: (err) => setDeleteError(err instanceof Error ? err.message : "Could not save. Try again."),
    });
  };

  const failDelete = (err: unknown) => {
    setLoss(null);
    setDeleteError(err instanceof Error ? err.message : "Could not delete. Try again.");
  };
  const removeCategory = (category: { id: string; name: string }) => deleteCategory.mutate(category.id, { onSuccess: deleted(category.name), onError: failDelete });
  const remove = () => {
    setDeleteError(null);
    if (edit.kind === "group" && edit.group) deleteGroup.mutate(edit.group.id, { onSuccess: deleted(edit.group.name), onError: failDelete });
    if (edit.kind === "category" && edit.category) {
      const { category } = edit;
      previewDelete.mutate({ id: category.id, month }, {
        onSuccess: (effect) => {
          const found = deletionLoss(effect);
          if (found) setLoss(found);
          else removeCategory(category);
        },
        onError: failDelete,
      });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{existing ? `Edit ${noun}` : `Add ${noun}`}</DialogTitle>
          {edit.kind === "group" ? <DialogDescription>Groups hold related categories, such as Bills or Everyday.</DialogDescription>
            : existing ? null
              : <DialogDescription>{income ? "An income category is where money comes from, such as Salary or Rent received." : "A category is something you spend on, such as Groceries or Medicines."}</DialogDescription>}
        </DialogHeader>
        <form ref={form} onSubmit={(event) => { event.preventDefault(); save(); }}>
          <FieldGroup>
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="category-edit-name">Name</FieldLabel>
              <Input id="category-edit-name" autoFocus value={name} disabled={busy} onChange={(event) => setName(event.target.value)}
                aria-invalid={error ? true : undefined} aria-describedby={error ? "category-edit-error" : undefined} />
              {error ? <FieldError id="category-edit-error">{error}</FieldError> : null}
            </Field>
            {edit.kind === "category" ? (
              <Field>
                <FieldLabel htmlFor="category-edit-group">Group</FieldLabel>
                <NativeSelect id="category-edit-group" value={groupId} disabled={busy} onChange={(event) => setGroupId(event.target.value)}>
                  {choices.map((group) => <NativeSelectOption key={group.id} value={group.id}>{group.name}</NativeSelectOption>)}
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
                  {type === "income" && "For money coming in, such as salary or sales. It goes to Ready to Assign."}
                  {type === "spending" && "Payments count toward spending. Money back counts as a refund."}
                  {type === "investing" && "Past and future contributions appear under Invested. Your budget stays the same."}
                </p>
              </Field>
            )}
          </FieldGroup>
          {deleteError ? <Alert variant="destructive" className="mt-6"><AlertDescription>{deleteError}</AlertDescription></Alert> : null}
          <DialogFooter variant="split" className="mt-6">
            {existing ? (
              <div className="flex gap-2">
                <Button type="button" variant="danger" disabled={busy} onClick={remove}>Delete</Button>
                {edit.kind === "category" && edit.category ? <Button type="button" variant="outline" disabled={busy}
                  onClick={() => setHidden(edit.category!, !edit.category!.hidden)}>{edit.category.hidden ? "Show again" : "Hide"}</Button> : null}
              </div>
            ) : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
            </div>
          </DialogFooter>
        </form>
        {loss && edit.kind === "category" && edit.category ? (
          <AlertDialog open onOpenChange={(open) => { if (!open && !busy) setLoss(null); }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="wrap-anywhere">Delete {edit.category.name}?</AlertDialogTitle>
                <AlertDialogDescription>{loss.join(" ")} You can undo this right away, or later in History.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" disabled={busy} onClick={() => removeCategory(edit.category!)}>Delete</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
