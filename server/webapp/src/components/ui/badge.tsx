import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-2xl border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        // Money tones. These state a FACT about an amount and are never
        // interaction, so they are separated from `default` (the brand teal) by
        // hue. Colour is never the only signal: the amount inside always keeps
        // its sign and the chip always carries a word.
        //
        // Every money chip composites its own ink at 10% in BOTH themes. A
        // heavier dark wash drops a light ink to ~3.5:1 against the chip it
        // sits on, which src/test/tokenContrast.test.ts pins at AA.
        destructive:
          "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
        positive:
          "bg-positive/10 text-positive focus-visible:ring-positive/20 [a]:hover:bg-positive/20",
        // Chart-meaning amounts on a neutral wash: money-in for money held,
        // money-out for overspent and debt, a fact rather than an alarm. An
        // own-hue wash would need lighter inks than the chart mark band allows.
        "money-in":
          "bg-muted text-money-in focus-visible:ring-money-in/20 [a]:hover:bg-accent",
        "money-out":
          "bg-muted text-money-out focus-visible:ring-money-out/20 [a]:hover:bg-accent",
        warning:
          "bg-warning/10 text-warning focus-visible:ring-warning/20 [a]:hover:bg-warning/20",
        // Status pills: foreground ink on a soft fill of the state's meaning.
        // The word or the signed amount inside still carries the state.
        "soft-in": "bg-money-in-soft text-foreground [a]:hover:bg-money-in-soft/80",
        "soft-warning": "bg-warning-soft text-foreground [a]:hover:bg-warning-soft/80",
        "soft-out": "bg-money-out-soft text-foreground [a]:hover:bg-money-out-soft/80",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        link: "text-primary underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  })
}

export { Badge, badgeVariants }
