import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const inputVariants = cva("", {
  variants: {
    variant: {
      default: "",
      /** The one amount a dialog asks for. */
      lead: "h-12 text-xl font-semibold tabular-nums md:text-xl",
      /** Typed over a figure in a table. */
      cell: "h-7 text-end tabular-nums",
      /** Beside a search icon, which is all that shows where the page is narrow. */
      search: "border-border ps-9 @max-xl/page:pe-0 @max-xl/page:placeholder:text-transparent",
    },
  },
  defaultVariants: { variant: "default" },
})

function Input({ className, type, variant, ...props }: React.ComponentProps<"input"> & VariantProps<typeof inputVariants>) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-lg border border-control-border bg-card px-3 py-1 text-base transition-[color,box-shadow] duration-(--motion-slow) outline-hidden file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        inputVariants({ variant }),
        className
      )}
      {...props}
    />
  )
}

export { Input }
