import { useLayoutEffect, useState, type ReactNode } from "react";
import { Menu } from "lucide-react";
import { Link, useLocation } from "react-router";

import { Brand } from "./TopBar";
import { AccountLinks } from "./SideRail";
import { cn } from "cn";
import {
  OUTLOOK_NAV,
  PRIMARY_NAV,
  SETTINGS_NAV,
} from "./nav";
import { AccountMenu } from "./AccountMenu";
import { ThemeToggle } from "./ThemeToggle";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

export function MobileTopBar({ children, onOpenAddAccount }: { children: ReactNode; onOpenAddAccount: () => void }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-be bg-card px-4">
      <Brand />
      {children}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger
          render={<Button variant="ghost" size="icon" />}
          aria-label="Open workspace menu"
        >
          <Menu />
        </SheetTrigger>
        <SheetContent side="right" className="w-[20rem] max-w-[calc(100%-3rem)]">
          <SheetHeader className="pb-2">
            <SheetTitle>Worthnook</SheetTitle>
          </SheetHeader>
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 pb-4">
            <nav aria-label="Planning">
              {OUTLOOK_NAV.map(item => <Link key={item.to} to={item.to} onClick={close}
                className="focus-ring flex min-h-(--touch) items-center gap-2 rounded-lg px-3 font-semibold hover:bg-accent active:bg-accent">
                <item.icon className="size-5 text-primary" aria-hidden="true" /> {item.label}
              </Link>)}
            </nav>
            <AccountLinks onNavigate={close} onOpenAddAccount={() => { close(); onOpenAddAccount(); }} />
            <section className="flex flex-col gap-0.5" aria-label="Settings">
              <Link to={SETTINGS_NAV.to} className="focus-ring flex min-h-(--touch) items-center gap-2 rounded-lg px-3 text-sm font-semibold hover:bg-accent active:bg-accent" onClick={close}>
                <SETTINGS_NAV.icon className="size-4" aria-hidden="true" /> {SETTINGS_NAV.label}
              </Link>
            </section>
          </div>
          <div className="mt-auto flex flex-col gap-2 px-6 pb-6">
            <Separator />
            <div className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <AccountMenu onNavigate={close} />
              </div>
              <ThemeToggle iconOnly />
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </header>
  );
}

export function MobileBottomBar() {
  const location = useLocation();

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-bottom-bar", "");
    return () => document.documentElement.removeAttribute("data-bottom-bar");
  }, []);

  return (
    <nav
      className="grid h-[calc(var(--bottom-bar-height)+env(safe-area-inset-bottom))] shrink-0 grid-cols-5 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md"
      aria-label="Primary"
    >
      {PRIMARY_NAV.map((item) => {
        const Icon = item.icon;
        const active = item.to === location.pathname;
        return (
          <Link
            key={item.to}
            to={item.to}
            className={cn(
              "focus-ring -outline-offset-2 flex flex-col items-center justify-center gap-1 rounded-xl text-[0.6875rem] font-semibold text-muted-foreground transition-colors hover:text-foreground active:bg-accent",
              active && "text-primary hover:text-primary",
            )}
            aria-current={active ? "page" : undefined}
          >
            <span className={cn("rounded-full px-3 py-0.5", active && "bg-money-in-soft")}>
              <Icon className="size-5" strokeWidth={active ? 2.2 : 1.7} aria-hidden="true" />
            </span>
            <span className="whitespace-nowrap">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
