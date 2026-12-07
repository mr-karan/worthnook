import { Link, Outlet } from "react-router";

import { SkipLink } from "@/components/SkipLink";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { cn } from "@/lib/utils";

const BRAND_MARK = "grid size-7 place-items-center rounded-lg font-sans text-sm font-extrabold";

export function AuthShell() {
  return (
    <div className="flex min-h-svh bg-background lg:grid lg:grid-cols-2">
      <SkipLink />
      <aside className="relative isolate m-2.5 hidden flex-col justify-between overflow-hidden rounded-[2rem] bg-panel p-12 text-panel-foreground after:pointer-events-none after:absolute after:-top-24 after:-right-24 after:-z-10 after:size-96 after:rounded-full after:border-[4rem] after:border-current after:opacity-[0.06] lg:flex">
        <Link to="/" className="focus-ring flex w-fit items-center gap-2.5 rounded-lg font-heading text-lg font-bold tracking-[-0.02em]">
          <span className={cn(BRAND_MARK, "bg-panel-foreground text-panel")} aria-hidden="true">W</span>
          Worthnook
        </Link>
        <div className="flex max-w-lg flex-col gap-5">
          <p className="display-title text-6xl">Give every rupee a job.</p>
          <p className="text-lg text-panel-muted">A zero-based budget you host yourself. The data stays in one SQLite file on your server.</p>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 p-4 lg:justify-end">
          <Link to="/" className="focus-ring flex items-center gap-2.5 rounded-lg font-heading text-[1.0625rem] font-bold tracking-[-0.02em] lg:hidden">
            <span className={cn(BRAND_MARK, "bg-primary text-primary-foreground")} aria-hidden="true">W</span>
            Worthnook
          </Link>
          <ThemeToggle iconOnly />
        </header>
        <Outlet />
      </div>
    </div>
  );
}
