import { useNavigate } from "react-router";

import { toast } from "@/components/ui/toast";

import { useUndo } from "./UndoProvider";

/** Says what a bulk edit did. One change can be undone here. More were saved in batches, so History has them. */
export function useBulkDone() {
  const { trackChange } = useUndo();
  const navigate = useNavigate();
  return (label: string, changeIds: number[]) => {
    if (changeIds.length === 1) return trackChange({ changeId: changeIds[0]!, label });
    toast.add({ title: label, type: "success", ...(changeIds.length > 1 && { actionProps: { children: "History", onClick: () => navigate("/history") } }) });
  };
}
