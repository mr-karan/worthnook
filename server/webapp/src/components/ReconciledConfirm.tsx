import { useRef } from "react";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useReconciledQuestion } from "@/lib/reconciled";
import { momentDate, useHouseholdTimeZone } from "@/pages/transactions/registerFormat";

/** Asks before an edit changes a balance that was checked. One is mounted for the whole app; `withReconciled` opens it. */
export function ReconciledConfirm() {
  const question = useReconciledQuestion();
  const timeZone = useHouseholdTimeZone();
  // Keeps its words while it fades out.
  const shown = useRef(question);
  if (question) shown.current = question;
  return (
    <AlertDialog open={question !== null} onOpenChange={(open) => { if (!open) question?.answer(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Change a checked balance?</AlertDialogTitle>
          <AlertDialogDescription>
            {shown.current && `You checked a balance that includes ${shown.current.several ? "some of these entries" : "this entry"} on ${momentDate(shown.current.reconciledAt, timeZone)}. If you go ahead, that balance will be wrong.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => question?.answer(true)}>Go ahead</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
