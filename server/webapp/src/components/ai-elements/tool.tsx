import * as React from "react"
import type { ToolUIPart } from "ai"
import { ChevronDownIcon, WrenchIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

/**
 * The shadcn AI Elements Tool pattern on Base UI's Collapsible. The header
 * names the step and its state in words; the panel holds the arguments the
 * model sent, for a reader who wants to check them.
 */

type ToolState = ToolUIPart["state"]

const STATE_LABEL: Record<ToolState, string> = {
  "input-streaming": "Preparing",
  "input-available": "Running",
  "approval-requested": "Needs approval",
  "approval-responded": "Answered",
  "output-available": "Done",
  "output-error": "Failed",
  "output-denied": "Declined",
}

const STATE_TONE: Record<ToolState, React.ComponentProps<typeof Badge>["variant"]> = {
  "input-streaming": "secondary",
  "input-available": "secondary",
  "approval-requested": "warning",
  "approval-responded": "secondary",
  "output-available": "positive",
  "output-error": "destructive",
  "output-denied": "outline",
}

function Tool({ className, ...props }: React.ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible
      data-slot="tool"
      className={cn("w-full rounded-lg border bg-card text-card-foreground", className)}
      {...props}
    />
  )
}

function ToolHeader({ title, state, className, ...props }: React.ComponentProps<typeof CollapsibleTrigger> & { title: string; state: ToolState }) {
  return (
    <CollapsibleTrigger
      data-slot="tool-header"
      className={cn("group flex w-full items-center gap-2 px-3 py-2 text-left text-sm", className)}
      {...props}
    >
      <WrenchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
      <Badge variant={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge>
      <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180" aria-hidden="true" />
    </CollapsibleTrigger>
  )
}

function ToolContent({ className, ...props }: React.ComponentProps<typeof CollapsibleContent>) {
  return <CollapsibleContent data-slot="tool-content" className={cn("border-t px-3 py-2", className)} {...props} />
}

function ToolInput({ input, className, ...props }: React.ComponentProps<"div"> & { input: unknown }) {
  return (
    <div data-slot="tool-input" className={cn("flex flex-col gap-1", className)} {...props}>
      <p className="text-xs font-medium text-muted-foreground">Sent</p>
      <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs">{JSON.stringify(input ?? {}, null, 2)}</pre>
    </div>
  )
}

function ToolOutput({ summary, errorText, className, ...props }: React.ComponentProps<"p"> & { summary?: string; errorText?: string }) {
  if (!summary && !errorText) return null
  return (
    <p
      data-slot="tool-output"
      className={cn("px-3 pb-2 text-sm", errorText ? "text-destructive" : "text-muted-foreground", className)}
      {...props}
    >
      {errorText ?? summary}
    </p>
  )
}

export { Tool, ToolHeader, ToolContent, ToolInput, ToolOutput }
