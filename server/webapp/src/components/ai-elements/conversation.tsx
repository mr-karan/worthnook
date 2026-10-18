import * as React from "react"
import { cn } from "cn"

/**
 * The shadcn AI Elements Conversation pattern without its scroll library: the
 * log follows new content while the reader is at the bottom, and stays put
 * once they scroll up to read an earlier answer.
 */

function Conversation({ className, children, ...props }: React.ComponentProps<"div">) {
  const ref = React.useRef<HTMLDivElement>(null)
  const following = React.useRef(true)
  React.useLayoutEffect(() => {
    const node = ref.current
    if (node && following.current) node.scrollTop = node.scrollHeight
  })
  return (
    <div
      ref={ref}
      role="log"
      data-slot="conversation"
      className={cn("relative min-h-0 flex-1 overflow-y-auto", className)}
      onScroll={(event) => {
        const node = event.currentTarget
        following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
      }}
      {...props}
    >
      {children}
    </div>
  )
}

function ConversationContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="conversation-content" className={cn("flex flex-col gap-4 p-4", className)} {...props} />
}

function ConversationEmptyState({
  title,
  description,
  icon,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { title: string; description?: string; icon?: React.ReactNode }) {
  return (
    <div
      data-slot="conversation-empty-state"
      className={cn("flex flex-col items-center gap-3 px-4 py-8 text-center", className)}
      {...props}
    >
      {icon ? <div className="text-muted-foreground">{icon}</div> : null}
      <div className="flex flex-col gap-1">
        <p className="font-medium">{title}</p>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </div>
  )
}

export { Conversation, ConversationContent, ConversationEmptyState }
