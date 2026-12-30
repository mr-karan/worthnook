import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { AlertDialog, AlertDialogContent, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { useBackToClose } from "@/lib/backToClose"
import { pullToClose } from "@/lib/touch"
import { watchFields } from "@/lib/unsaved"
import { XIcon } from "lucide-react"

/** The second click of a double click on the opener lands on the backdrop, which would close the dialog again. */
const DOUBLE_CLICK_MS = 500

const FieldsContext = React.createContext<ReturnType<typeof watchFields> | null>(null)

/**
 * Escape, a click outside and Back ask first if they would lose what somebody typed. Close and Cancel do as they say.
 * `unsaved` replaces the dialog's own look at its fields, for a form that has more than one view.
 */
function Dialog({ open, onOpenChange, unsaved, children, ...props }: Omit<DialogPrimitive.Root.Props, "children"> & {
  unsaved?: boolean
  children?: React.ReactNode
}) {
  const openedAt = React.useRef(-Infinity)
  const actions = React.useRef<DialogPrimitive.Root.Actions | null>(null)
  const keep = React.useRef<HTMLButtonElement>(null)
  const [asking, setAsking] = React.useState(false)
  // Fresh fields for each opening.
  const fields = React.useMemo(watchFields, [open])
  React.useLayoutEffect(() => {
    if (open) openedAt.current = performance.now()
    else setAsking(false)
  }, [open])
  const losesWork = () => unsaved ?? fields.changed()
  useBackToClose(open, () => {
    if (asking) setAsking(false)
    else if (losesWork()) setAsking(true)
    else actions.current?.close()
  })
  return (
    <FieldsContext value={fields}>
      <DialogPrimitive.Root
        data-slot="dialog"
        open={open}
        actionsRef={actions}
        onOpenChange={(next, details) => {
          if (next) openedAt.current = performance.now()
          else if (details.reason === "outside-press" && performance.now() - openedAt.current < DOUBLE_CLICK_MS) return details.cancel()
          else if ((details.reason === "outside-press" || details.reason === "escape-key") && losesWork()) {
            details.cancel()
            return setAsking(true)
          }
          onOpenChange?.(next, details)
        }}
        {...props}
      >
        {children}
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent initialFocus={keep}>
            <AlertDialogTitle>Discard what you typed?</AlertDialogTitle>
            <AlertDialogFooter>
              <Button type="button" variant="ghost" onClick={() => { setAsking(false); actions.current?.close() }}>Discard</Button>
              <Button ref={keep} type="button" onClick={() => setAsking(false)}>Keep editing</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogPrimitive.Root>
    </FieldsContext>
  )
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-overlay bg-(--scrim) duration-(--motion-quick) supports-backdrop-filter:backdrop-blur-sm data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

function DialogPopup(props: DialogPrimitive.Popup.Props) {
  // The portal mounts on each open, before React autoFocus moves focus away from the opener.
  const [opener] = React.useState(() => document.activeElement)
  const [pull] = React.useState(pullToClose)
  const fields = React.useContext(FieldsContext)
  return (
    <DialogPrimitive.Popup
      {...pull}
      {...fields?.handlers}
      finalFocus={() => {
        if (!(opener instanceof HTMLElement) || opener === document.body) return true
        // lib/keepFocus.ts finds a place when the opener is gone, for example because it was deleted here.
        return opener.isConnected && opener
      }}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
}) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPopup
        data-slot="dialog-content"
        className={cn(
          "touch-form fixed top-1/2 left-1/2 z-overlay grid w-full max-w-[calc(100%-2rem)] [max-block-size:calc(100dvh-2rem)] overflow-y-auto overscroll-contain -translate-x-1/2 -translate-y-1/2 gap-6 rounded-2xl bg-popover p-6 text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/5 duration-(--motion-quick) outline-none sm:max-w-md dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          showCloseButton && "[&_[data-slot=dialog-header]]:pe-14",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-4 end-4 bg-secondary"
                size="icon-sm"
              />
            }
          >
            <XIcon
            />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPopup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5", className)}
      {...props}
    />
  )
}

const footerVariants = {
  default: "flex-col-reverse sm:flex-row sm:justify-end",
  /** What removes the thing at one end, what saves it at the other. */
  split: "flex-row flex-wrap items-center justify-between",
  /** Under a body that scrolls. */
  bar: "flex-row flex-wrap justify-end border-bs bg-muted/40",
}

function DialogFooter({ className, variant = "default", ...props }: React.ComponentProps<"div"> & { variant?: keyof typeof footerVariants }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex gap-2",
        footerVariants[variant],
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "sheet-title",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
}
