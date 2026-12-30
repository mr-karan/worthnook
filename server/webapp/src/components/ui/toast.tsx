import * as React from "react"
import { Toast as ToastPrimitive } from "@base-ui/react/toast"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { XIcon, CircleCheckIcon, OctagonXIcon } from "lucide-react"

const toast = ToastPrimitive.createToastManager()

function ToastProvider({ ...props }: ToastPrimitive.Provider.Props) {
  return <ToastPrimitive.Provider {...props} />
}

function ToastPortal({ ...props }: ToastPrimitive.Portal.Props) {
  return <ToastPrimitive.Portal data-slot="toast-portal" {...props} />
}

type ViewportMouseEvent = Parameters<NonNullable<ToastPrimitive.Viewport.Props["onMouseEnter"]>>[0]

/** A touch screen keeps its hover where the finger lifted, so a hover pause there never ends. */
function useTouchInput(): () => boolean {
  const touched = React.useRef(false)
  React.useEffect(() => {
    const record = (event: PointerEvent) => {
      touched.current = event.pointerType === "touch"
    }
    document.addEventListener("pointerdown", record, true)
    return () => document.removeEventListener("pointerdown", record, true)
  }, [])
  return React.useCallback(
    () => touched.current || window.matchMedia?.("(pointer: coarse)").matches === true,
    [],
  )
}

const BUTTON_ROWS = ':is([role="dialog"], [role="alertdialog"]) [data-slot$="-footer"]'
const CLEARANCE_PX = 8

/** How far up the messages have to go to leave the focused control and a dialog's buttons in view. */
function useClearance(ref: React.RefObject<HTMLDivElement | null>): number {
  const count = ToastPrimitive.useToastManager().toasts.length
  const [lift, setLift] = React.useState(0)
  React.useEffect(() => {
    if (!count) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      // Focusing can scroll too, so look after that.
      frame = requestAnimationFrame(() => {
        const viewport = ref.current
        if (!viewport) return
        const { left, right } = viewport.getBoundingClientRect()
        const height = viewport.querySelector<HTMLElement>('[data-slot="toast"]')?.offsetHeight ?? 0
        // Where the messages would be without a lift.
        const lowest = viewport.offsetTop + viewport.offsetHeight
        const keep = [document.activeElement, ...document.querySelectorAll(BUTTON_ROWS)]
          .filter((element) => element !== null && element !== document.body && !viewport.contains(element))
          .map((element) => element!.getBoundingClientRect())
          .filter((box) => box.right > left && box.left < right)
          .sort((a, b) => b.top - a.top)
        let bottom = lowest
        for (const box of keep) if (box.bottom > bottom - height && box.top < bottom) bottom = box.top - CLEARANCE_PX
        // Something as tall as the page cannot be cleared.
        setLift(bottom - height < 0 ? 0 : lowest - bottom)
      })
    }
    measure()
    const events = ["focusin", "scrollend", "animationend", "resize"] as const
    for (const event of events) window.addEventListener(event, measure, true)
    return () => {
      cancelAnimationFrame(frame)
      for (const event of events) window.removeEventListener(event, measure, true)
    }
  }, [count, ref])
  return count ? lift : 0
}

function ToastViewport({ className, onMouseEnter, onMouseMove, ...props }: ToastPrimitive.Viewport.Props) {
  const touchInput = useTouchInput()
  const viewport = React.useRef<HTMLDivElement>(null)
  const lift = useClearance(viewport)
  const unlessTouch = (handler: ((event: ViewportMouseEvent) => void) | undefined) => (event: ViewportMouseEvent) => {
    if (touchInput()) event.preventBaseUIHandler()
    handler?.(event)
  }
  return (
    <ToastPrimitive.Viewport
      ref={viewport}
      data-slot="toast-viewport"
      style={lift ? { translate: `0 ${-lift}px` } : undefined}
      onMouseEnter={unlessTouch(onMouseEnter)}
      onMouseMove={unlessTouch(onMouseMove)}
      className={cn(
        "pointer-events-none fixed inset-x-4 bottom-[calc(var(--bottom-inset,0px)+--spacing(4))] z-overlay mx-auto w-auto max-w-sm rounded-2xl transition-transform focus-ring sm:end-4 sm:start-auto sm:mx-0 sm:w-full",
        className
      )}
      {...props}
    />
  )
}

function Toast({ className, ...props }: ToastPrimitive.Root.Props) {
  return (
    <ToastPrimitive.Root
      data-slot="toast"
      className={cn(
        "group/toast pointer-events-auto absolute end-0 bottom-0 z-[calc(1000-var(--toast-index))] w-full origin-bottom rounded-2xl! border bg-popover text-popover-foreground shadow-lg will-change-transform outline-none select-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "[--gap:0.75rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))]",
        "h-(--height) [transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))] [transition:transform_var(--motion-settle)_var(--ease-settle),opacity_var(--motion-settle),height_var(--motion)]",
        "after:absolute after:top-full after:start-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
        "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
        "data-limited:opacity-0 data-starting-style:[transform:translateY(150%)]",
        "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(150%)]",
        "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        className
      )}
      {...props}
    />
  )
}

function ToastContent({ className, ...props }: ToastPrimitive.Content.Props) {
  return (
    <ToastPrimitive.Content
      data-slot="toast-content"
      className={cn(
        "flex h-full items-center gap-3 overflow-hidden p-4 transition-opacity duration-(--motion-slow) ease-settle data-behind:opacity-0 data-expanded:opacity-100",
        className
      )}
      {...props}
    />
  )
}

function ToastTitle({ className, ...props }: ToastPrimitive.Title.Props) {
  return (
    <ToastPrimitive.Title
      data-slot="toast-title"
      className={cn("line-clamp-4 text-sm font-medium wrap-anywhere", className)}
      {...props}
    />
  )
}

function ToastDescription({
  className,
  ...props
}: ToastPrimitive.Description.Props) {
  return (
    <ToastPrimitive.Description
      data-slot="toast-description"
      className={cn("text-sm wrap-anywhere text-muted-foreground", className)}
      {...props}
    />
  )
}

function ToastAction({
  className,
  render = <Button variant="outline" size="sm" />,
  ...props
}: ToastPrimitive.Action.Props) {
  return (
    <ToastPrimitive.Action
      data-slot="toast-action"
      render={render}
      className={cn("shrink-0", className)}
      {...props}
    />
  )
}

function ToastClose({
  className,
  children,
  render = <Button variant="ghost" size="icon-sm" />,
  ...props
}: ToastPrimitive.Close.Props) {
  return (
    <ToastPrimitive.Close
      data-slot="toast-close"
      aria-label="Close toast"
      render={render}
      className={cn(
        "relative shrink-0 text-muted-foreground after:absolute after:-inset-2 after:content-[''] hover:text-foreground",
        className
      )}
      {...props}
    >
      {children ?? (
        <XIcon aria-hidden="true" />
      )}
    </ToastPrimitive.Close>
  )
}

function ToastIcon({ type }: { type: string | undefined }) {
  let icon: React.ReactNode = null

  if (type === "success") {
    icon = (
      <CircleCheckIcon aria-hidden="true" />
    )
  }

  if (type === "error") {
    icon = (
      <OctagonXIcon className="text-destructive" aria-hidden="true" />
    )
  }

  if (!icon) {
    return null
  }

  return (
    <span
      data-slot="toast-icon"
      className="shrink-0 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4"
    >
      {icon}
    </span>
  )
}

function ToastList() {
  const { toasts } = ToastPrimitive.useToastManager()

  return toasts.map((toastItem) => (
    <Toast key={toastItem.id} toast={toastItem}>
      <ToastContent>
        <ToastIcon type={toastItem.type} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <ToastTitle />
          <ToastDescription />
        </div>
        <ToastAction />
        <ToastClose />
      </ToastContent>
    </Toast>
  ))
}

const TOAST_TIMEOUT_MS = 4000

function Toaster({
  children,
  toastManager = toast,
  timeout = TOAST_TIMEOUT_MS,
  ...props
}: ToastPrimitive.Provider.Props) {
  return (
    <ToastProvider toastManager={toastManager} timeout={timeout} {...props}>
      {children}
      <ToastPortal>
        <ToastViewport>
          <ToastList />
        </ToastViewport>
      </ToastPortal>
    </ToastProvider>
  )
}

export { Toaster, toast }
