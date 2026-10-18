import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CollapsibleTrigger } from "@/components/ui/collapsible";

export function EvidenceTrigger({ children }: { children: string }) {
  return (
    <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="gap-2 [&_svg]:size-4" />}>
      {children}
      <ChevronDown data-icon="inline-end" aria-hidden="true" className="transition-transform group-data-panel-open/button:rotate-180" />
    </CollapsibleTrigger>
  );
}
