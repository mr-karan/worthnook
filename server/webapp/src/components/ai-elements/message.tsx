import * as React from "react"
import { cn } from "cn"

/**
 * The shadcn AI Elements Message pattern. A response is plain text with its
 * line breaks kept. Model output is untrusted, so it never becomes HTML: the
 * one markup read is **bold**, turned into React elements.
 */

function Message({ from, className, ...props }: React.ComponentProps<"div"> & { from: "user" | "assistant" | "system" }) {
  return (
    <div
      data-slot="message"
      data-from={from}
      className={cn("group flex w-full flex-col gap-2", from === "user" ? "items-end" : "items-start", className)}
      {...props}
    />
  )
}

function MessageContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-content"
      className={cn(
        "flex max-w-full min-w-0 flex-col gap-2 text-sm",
        "group-data-[from=user]:max-w-[85%] group-data-[from=user]:rounded-2xl group-data-[from=user]:bg-secondary group-data-[from=user]:px-3 group-data-[from=user]:py-2 group-data-[from=user]:text-secondary-foreground",
        className,
      )}
      {...props}
    />
  )
}

function MessageResponse({ className, children, ...props }: Omit<React.ComponentProps<"p">, "children"> & { children: string }) {
  // Split on **…**: odd pieces were inside the markers.
  const pieces = children.split(/\*\*(.+?)\*\*/g)
  return (
    <p data-slot="message-response" className={cn("whitespace-pre-wrap break-words leading-relaxed", className)} {...props}>
      {pieces.map((piece, index) => index % 2 === 1 ? <strong key={index} className="font-semibold">{piece}</strong> : piece)}
    </p>
  )
}

export { Message, MessageContent, MessageResponse }
