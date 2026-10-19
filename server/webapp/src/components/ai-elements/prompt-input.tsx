import * as React from "react"
import { ArrowUpIcon, Loader2Icon } from "lucide-react"
import { cn } from "cn"

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"

function PromptInput({
  className,
  onSubmit,
  children,
  ...props
}: Omit<React.ComponentProps<"form">, "onSubmit"> & {
  onSubmit: (text: string, event: React.FormEvent<HTMLFormElement>) => void
}) {
  return (
    <form
      data-slot="prompt-input"
      className={cn("w-full", className)}
      onSubmit={(event) => {
        event.preventDefault()
        const field = event.currentTarget.elements.namedItem("message")
        onSubmit(field instanceof HTMLTextAreaElement ? field.value : "", event)
      }}
      {...props}
    >
      <InputGroup className="overflow-hidden rounded-xl bg-card">{children}</InputGroup>
    </form>
  )
}

/** Enter submits and Shift+Enter is ignored, because an entry is one line; an IME composition never submits half-typed. */
function PromptInputTextarea({
  className,
  onKeyDown,
  onChange,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <InputGroupTextarea
      name="message"
      rows={1}
      className={cn("min-h-16 px-5 py-5 text-xl md:text-xl", className)}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (event.defaultPrevented || event.key !== "Enter" || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (!event.shiftKey) event.currentTarget.form?.requestSubmit()
      }}
      onChange={(event) => {
        if (event.target.value.includes("\n")) event.target.value = event.target.value.replace(/\s*\n\s*/g, " ")
        onChange?.(event)
      }}
      {...props}
    />
  )
}

function PromptInputFooter({ className, ...props }: React.ComponentProps<typeof InputGroupAddon>) {
  return (
    <InputGroupAddon
      align="block-end"
      className={cn("justify-between gap-2 px-4 pb-3", className)}
      {...props}
    />
  )
}

function PromptInputTools({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex min-w-0 items-center gap-1", className)} {...props} />
}

function PromptInputSubmit({
  pending = false,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof InputGroupButton>, "type"> & { pending?: boolean }) {
  return (
    <InputGroupButton
      type="submit"
      variant="default"
      size="icon-sm"
      aria-busy={pending || undefined}
      className={cn("rounded-full", className)}
      {...props}
    >
      {children ?? (pending
        ? <Loader2Icon className="animate-spin" aria-hidden="true" />
        : <ArrowUpIcon aria-hidden="true" />)}
    </InputGroupButton>
  )
}

export {
  PromptInput,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputSubmit,
}
