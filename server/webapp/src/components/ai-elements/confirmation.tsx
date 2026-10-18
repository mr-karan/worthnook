import * as React from "react"
import type { ToolUIPart } from "ai"
import { cn } from "cn"

import { Button } from "@/components/ui/button"

/**
 * The shadcn AI Elements Confirmation pattern: the approval a tool call waits
 * for, and afterwards the answer the person gave. Children choose what each
 * stage shows; the stage comes from the tool part, never local state.
 */

type ToolState = ToolUIPart["state"]
type Approval = { id: string; approved?: boolean; reason?: string } | undefined

const ConfirmationContext = React.createContext<{ approval: Approval; state: ToolState } | null>(null)

function useConfirmation() {
  const context = React.useContext(ConfirmationContext)
  if (!context) throw new Error("Confirmation parts must sit inside <Confirmation>")
  return context
}

function Confirmation({
  approval,
  state,
  className,
  ...props
}: React.ComponentProps<"div"> & { approval: Approval; state: ToolState }) {
  if (!approval || state === "input-streaming" || state === "input-available") return null
  return (
    <ConfirmationContext.Provider value={{ approval, state }}>
      <div
        data-slot="confirmation"
        data-state={state}
        className={cn(
          "flex flex-col gap-3 rounded-lg border p-3 text-sm",
          state === "approval-requested" ? "border-warning/40 bg-warning/5" : "bg-muted/40",
          className,
        )}
        {...props}
      />
    </ConfirmationContext.Provider>
  )
}

function ConfirmationTitle({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="confirmation-title" className={cn("font-medium", className)} {...props} />
}

function ConfirmationRequest({ children }: { children?: React.ReactNode }) {
  const { state } = useConfirmation()
  return state === "approval-requested" ? <>{children}</> : null
}

function ConfirmationAccepted({ children }: { children?: React.ReactNode }) {
  const { approval, state } = useConfirmation()
  const answered = state === "approval-responded" || state === "output-available" || state === "output-error"
  return answered && approval?.approved === true ? <>{children}</> : null
}

function ConfirmationRejected({ children }: { children?: React.ReactNode }) {
  const { approval, state } = useConfirmation()
  const answered = state === "approval-responded" || state === "output-denied"
  return answered && approval?.approved === false ? <>{children}</> : null
}

function ConfirmationActions({ className, ...props }: React.ComponentProps<"div">) {
  const { state } = useConfirmation()
  if (state !== "approval-requested") return null
  return <div data-slot="confirmation-actions" className={cn("flex flex-wrap gap-2", className)} {...props} />
}

function ConfirmationAction(props: React.ComponentProps<typeof Button>) {
  return <Button type="button" size="sm" {...props} />
}

export {
  Confirmation,
  ConfirmationTitle,
  ConfirmationRequest,
  ConfirmationAccepted,
  ConfirmationRejected,
  ConfirmationActions,
  ConfirmationAction,
}
