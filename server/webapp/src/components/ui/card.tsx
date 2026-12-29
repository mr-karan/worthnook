import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cn } from "cn"

function Card({
  className,
  size = "default",
  variant = "section",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" | "lg"; variant?: "section" | "surface" }) {
  return (
    <div
      data-slot="card"
      data-size={size}
      data-variant={variant}
      role={props["aria-labelledby"] || props["aria-label"] ? "region" : undefined}
      className={cn(
        "group/card flex flex-col gap-(--card-spacing) overflow-clip text-sm text-card-foreground [--card-spacing:--spacing(5)] data-[size=sm]:[--card-spacing:--spacing(4)] data-[size=lg]:[--card-spacing:--spacing(6)] data-[size=lg]:sm:[--card-spacing:--spacing(7)]",
        variant === "section" && "surface py-(--card-spacing) shadow-xs has-[.border-t[data-slot=card-footer]]:pb-3 [--card-px:var(--card-spacing)] dark:shadow-none",
        variant === "surface" && "rounded-2xl bg-card py-(--card-spacing) shadow-card ring-1 ring-foreground/6 [--card-px:var(--card-spacing)] has-[>img:first-child]:pt-0 dark:shadow-none dark:ring-foreground/10",
        className
      )}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-1.5 px-(--card-px) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

function CardTitle({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      { className: cn("sheet-title", className) },
      props
    ),
    render,
    state: { slot: "card-title" },
  })
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-(--card-px)", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center px-(--card-px) [.border-t]:pt-3",
        className
      )}
      {...props}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
