import { Outlet } from "react-router";

import { SkipLink } from "@/components/SkipLink";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { Brand } from "./TopBar";

export function AuthShell() {
  return (
    <div className="flex min-h-svh bg-background lg:grid lg:grid-cols-2">
      <SkipLink />
      <aside className="relative isolate m-2.5 hidden flex-col justify-between overflow-hidden rounded-[2rem] bg-panel p-12 text-panel-foreground after:pointer-events-none after:absolute after:-top-24 after:-right-24 after:-z-10 after:size-96 after:rounded-full after:border-[4rem] after:border-current after:opacity-[0.06] lg:flex">
        <Brand />
        <div className="flex max-w-lg flex-col gap-5">
          <p className="display-title text-6xl">Plan where your money goes.</p>
          <p className="text-lg text-panel-muted">Set money aside by category. Track each bill and purchase on your own server.</p>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 p-4 lg:justify-end">
          <div className="lg:hidden"><Brand /></div>
          <ThemeToggle iconOnly />
        </header>
        <Outlet />
      </div>
    </div>
  );
}
