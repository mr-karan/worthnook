import { Outlet } from "react-router";

import { SkipLink } from "@/components/SkipLink";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { Brand } from "./TopBar";

export function AuthShell() {
  return (
    <div className="flex min-h-dvh bg-background lg:grid lg:grid-cols-2">
      <SkipLink />
      <aside className="auth-landscape m-3 hidden flex-col gap-12 rounded-2xl bg-panel p-12 text-panel-foreground lg:flex">
        <Brand />
        <p className="display-title max-w-[14ch] text-[clamp(2.5rem,1rem+3vw,4rem)]">Plan where your money goes.</p>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="valley flex min-h-24 items-start justify-between gap-3 bg-panel p-4 text-panel-foreground lg:min-h-0 lg:justify-end lg:bg-transparent lg:text-foreground lg:before:hidden">
          <div className="lg:hidden"><Brand /></div>
          <ThemeToggle iconOnly className="max-lg:bg-panel max-lg:text-panel-foreground" />
        </header>
        <Outlet />
      </div>
    </div>
  );
}
