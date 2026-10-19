import type { ReactNode } from "react";

import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** Overflow is clipped, not hidden: `hidden` makes a scroll container, so a sticky table header would stick to the panel. */
export function Panel({
  title,
  right,
  children,
  className,
  contentClassName,
  flush = false,
  ...props
}: React.ComponentProps<typeof Card> & {
  title?: string;
  right?: ReactNode;
  children: ReactNode;
  contentClassName?: string;
  flush?: boolean;
}) {
  return (
    <Card className={cn("overflow-clip", className)} {...props}>
      {(title || right) && (
        <CardHeader>
          {title ? <CardTitle render={<h2 />}>{title}</CardTitle> : null}
          {right ? <CardAction>{right}</CardAction> : null}
        </CardHeader>
      )}
      <CardContent className={cn(flush && "px-0", contentClassName)}>{children}</CardContent>
    </Card>
  );
}
