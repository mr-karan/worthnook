import * as React from "react"
import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-semibold whitespace-nowrap transition-colors outline-hidden select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 active:brightness-90 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground shadow-xs inset-shadow-2xs inset-shadow-white/15 hover:bg-primary/88",
        outline:
          "border-control-edge bg-control-fill shadow-xs dark:border-control-edge hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:shadow-none dark:hover:bg-input/30",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        quiet:
          "text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        danger:
          "text-destructive hover:bg-muted hover:text-foreground dark:hover:bg-muted/50",
        /** One of a row of filters. Give it aria-pressed. */
        filter:
          "text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:border-border aria-pressed:bg-card aria-pressed:text-primary aria-pressed:shadow-xs dark:hover:bg-muted/50",
        /** Opens a picker, and sits among inputs. */
        field:
          "border-control-border bg-card font-normal hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-input/30",
        /** On the dark panel that holds a page's lead figure. */
        panel: "bg-panel-foreground text-panel hover:bg-panel-muted @max-md/page:px-2",
        /** Only what is inside it shows. */
        bare: "",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-9 gap-1.5 px-4 has-data-[icon=inline-end]:pe-3 has-data-[icon=inline-start]:ps-3 pointer-coarse:h-touch pointer-coarse:px-4",
        xs: "h-6 gap-1 px-2.5 text-xs has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2 [&_svg:not([class*='size-'])]:size-3 pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        sm: "h-8 gap-1 px-3.5 has-data-[icon=inline-end]:pe-2.5 has-data-[icon=inline-start]:ps-2.5 pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        lg: "h-10 gap-2 px-5 has-data-[icon=inline-end]:pe-4 has-data-[icon=inline-start]:ps-4 pointer-coarse:h-touch",
        filter:
          "h-9 gap-1 px-3 @max-md/page:px-2 @max-md/page:text-xs pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        pill: "h-8 gap-1 rounded-full px-4 font-normal pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        /** As wide as the list or menu it is a line of. */
        row: "h-9 w-full justify-start gap-2 px-3 pointer-coarse:h-touch",
        "row-sm": "h-8 w-full justify-start gap-1 px-3 text-xs pointer-coarse:min-block-touch",
        /** Two facts, one at each end, that may take two lines. */
        wrap: "min-h-touch flex-wrap justify-between gap-1.5 rounded-xl px-4 py-2 whitespace-normal",
        /** In a line of text, or level with its edge. */
        inline: "relative h-auto gap-1 p-0 after:absolute after:-inset-0.5 pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        flush: "h-8 gap-1 px-0 pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        /** Around content that brings its own size. */
        bare: "h-auto justify-start rounded-md border-0 p-0 text-start font-normal whitespace-normal pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        "bare-xs": "h-auto justify-start rounded-md border-0 p-0 text-start text-xs font-normal whitespace-normal pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        /** Its icon alone where the page is narrow. */
        "sm-or-icon": "h-8 gap-1 px-3.5 @max-md/page:size-10 @max-md/page:px-0 has-data-[icon=inline-start]:ps-2.5 @max-md/page:has-data-[icon=inline-start]:ps-0 pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        icon: "size-9 pointer-coarse:size-touch",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3 pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        "icon-sm": "size-8 pointer-coarse:min-block-touch pointer-coarse:min-inline-touch",
        "icon-lg": "size-10 pointer-coarse:size-touch",
        "icon-touch": "size-touch rounded-xl",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  ref,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  const own = React.useRef<HTMLButtonElement>(null)
  const setRef = React.useCallback((node: HTMLButtonElement | null) => {
    own.current = node
    if (typeof ref === "function") return ref(node)
    if (ref) ref.current = node
  }, [ref])
  return (
    <ButtonPrimitive
      ref={setRef}
      // The browser drops focus from a disabled button. The one just pressed keeps it, and still ignores a second press.
      focusableWhenDisabled={!!props.disabled && own.current !== null && own.current === document.activeElement}
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
