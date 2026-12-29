import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const labelVariants = cva(
  "flex items-center gap-2 text-sm select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "leading-none font-medium",
        /** Around a checkbox or radio button, in a list of them. */
        option: "cursor-pointer rounded-md px-2 py-1.5 font-medium hover:bg-accent",
        chip: "cursor-pointer rounded-2xl border px-3 py-1.5 font-medium has-data-checked:bg-accent",
      },
    },
    defaultVariants: { variant: "default" },
  }
)

function Label({ className, variant, ...props }: React.ComponentProps<"label"> & VariantProps<typeof labelVariants>) {
  return (
    <label
      data-slot="label"
      className={cn(labelVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Label }
