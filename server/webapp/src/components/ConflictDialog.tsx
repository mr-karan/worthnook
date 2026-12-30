import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/** Two people edited the same thing. Closing it answers nothing, so what was typed stays. */
export function ConflictDialog({ title, busy, onTheirs, onMine, onClose }: {
  title: string; busy?: boolean; onTheirs: () => void; onMine: () => void; onClose: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription>Use that change, or save yours over it?</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onTheirs}>Use that change</Button>
          <Button type="button" disabled={busy} onClick={onMine}>Save mine</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
