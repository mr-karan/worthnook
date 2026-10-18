import type { ReactNode } from "react";

import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** One containment layer for a working surface. Nested cards waste space and
 * obscure hierarchy, so a Panel never contains another Panel. A titled Panel
 * is a page section, so its title is an h2 under the page's h1.
 *
 * `flush` drops the content padding so a register table can sit against the
 * panel edge. Overflow is clipped, not hidden: `hidden` would make the panel a
 * scroll container and a sticky table header would stick to the panel instead
 * of the page. */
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
