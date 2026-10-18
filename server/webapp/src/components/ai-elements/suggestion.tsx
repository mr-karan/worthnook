import * as React from "react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"

/**
 * The shadcn AI Elements Suggestion pattern on this project's Button. The
 * chips wrap instead of scrolling sideways, so a phone shows every one.
 */

function Suggestions({ className, ...props }: React.ComponentProps<"div">) {
  return <div role="group" className={cn("flex flex-wrap gap-2", className)} {...props} />
}

function Suggestion({
  suggestion,
  onClick,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "onClick"> & {
  suggestion: string
  onClick?: (suggestion: string) => void
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className={cn("max-w-full rounded-full px-4 font-normal", className)}
      onClick={() => onClick?.(suggestion)}
      {...props}
    >
      <span className="truncate">{children ?? suggestion}</span>
    </Button>
  )
}

export { Suggestions, Suggestion }
