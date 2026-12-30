import * as React from "react"
import { cn } from "cn"

/** `label` names the table, and the area around it that the keyboard can scroll. */
function Table({ className, label, ...props }: React.ComponentProps<"table"> & { label: string }) {
  return (
    <div
      data-slot="table-container"
      role="region"
      aria-label={label}
      tabIndex={0}
      className="focus-ring relative w-full overflow-x-auto overscroll-x-contain -outline-offset-2"
    >
      <table
        data-slot="table"
        aria-label={label}
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b [&_tr]:hover:bg-transparent", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

const rowVariants = {
  default: "hover:bg-muted/60",
  /** Heads the rows under it. */
  group: "bg-muted font-semibold hover:bg-muted",
  /** Opens its details beside the table. The open one has data-selected. */
  choice:
    "hover:bg-accent/50 data-selected:bg-accent/60 data-selected:*:first:relative data-selected:*:first:before:absolute data-selected:*:first:before:inset-y-0 data-selected:*:first:before:start-0 data-selected:*:first:before:w-0.5 data-selected:*:first:before:bg-primary",
}

function TableRow({ className, variant = "default", ...props }: React.ComponentProps<"tr"> & { variant?: keyof typeof rowVariants }) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors has-aria-expanded:bg-muted/60 data-[state=selected]:bg-muted",
        rowVariants[variant],
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, numeric, ...props }: React.ComponentProps<"th"> & { numeric?: boolean }) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-2 text-start align-middle column-head whitespace-nowrap first:ps-4 last:pe-4 [&:has([role=checkbox])]:pe-0",
        numeric && "text-end",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, numeric, ...props }: React.ComponentProps<"td"> & { numeric?: boolean }) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "px-2 py-2.5 align-middle whitespace-nowrap first:ps-4 last:pe-4 [&:has([role=checkbox])]:pe-0",
        numeric && "text-end tabular-nums",
        className
      )}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
}
