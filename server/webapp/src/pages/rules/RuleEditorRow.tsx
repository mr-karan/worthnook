import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function RuleEditorRow({ field, operator, children, kind, onRemove }: {
  field: ReactNode;
  operator?: ReactNode;
  children?: ReactNode;
  kind: "condition" | "action";
  onRemove: () => void;
}) {
  return (
    <div role="group" aria-label={`${kind === "condition" ? "Condition" : "Action"} row`} className="flex flex-wrap items-start gap-2 md:flex-nowrap">
      <div className="flex min-w-0 flex-1 gap-2 md:w-82 md:flex-none">
        <div className={operator ? "min-w-0 flex-1 md:w-44 md:flex-none" : "min-w-0 flex-1"}>{field}</div>
        {operator ? <div className="min-w-0 flex-1 md:w-36 md:flex-none">{operator}</div> : null}
      </div>
      <div className={children ? "order-last w-full min-w-0 md:order-none md:w-auto md:flex-1" : "hidden md:block md:flex-1"}>{children}</div>
      <div className="flex w-10 shrink-0 justify-center">
        <Tooltip>
          <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" aria-label={`Remove ${kind}`} onClick={onRemove} />}>
            <Trash2 aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>Remove {kind}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
