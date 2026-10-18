import { Link, Outlet } from "react-router";

import { SkipLink } from "@/components/SkipLink";
import { ThemeToggle } from "@/components/shell/ThemeToggle";

export function AuthShell() {
  return (
    <div className="flex min-h-[calc(100svh-var(--demo-banner-height,0px))] flex-col bg-background">
      <SkipLink />
      <header className="flex items-center justify-between gap-3 p-4">
        <Link to="/" className="font-heading text-base font-semibold">Worthnook</Link>
        <ThemeToggle iconOnly />
      </header>
      <Outlet />
    </div>
  );
}
