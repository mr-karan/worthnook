import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

export function PlanSection({ title, summary, summarySlot, warning, children }: {
  title: string;
  summary: string;
  summarySlot: string;
  warning?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 min-[82rem]:col-start-1">
      <Card size="sm" role="region" aria-label={title}>
        <CardHeader>
          <CardTitle><h2>{title}</h2></CardTitle>
          <CardAction>
            <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
              {open ? "Hide" : "Show"}
              <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
            </CollapsibleTrigger>
          </CardAction>
        </CardHeader>
        <CardContent>
          <p data-slot={summarySlot} className="text-sm">{summary}</p>
          {warning ? <p className="mt-1 text-sm text-muted-foreground">{warning}</p> : null}
          <CollapsibleContent className="mt-3 flex flex-col gap-3">{children}</CollapsibleContent>
        </CardContent>
      </Card>
    </Collapsible>
  );
}
