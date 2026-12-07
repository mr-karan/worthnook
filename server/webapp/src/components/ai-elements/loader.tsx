import * as React from "react"
import { cn } from "cn"

import { Spinner } from "@/components/ui/spinner"

function Loader({ label = "Thinking", className, ...props }: React.ComponentProps<"div"> & { label?: string }) {
  return (
    <div role="status" data-slot="loader" className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)} {...props}>
      <Spinner aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}

export { Loader }
