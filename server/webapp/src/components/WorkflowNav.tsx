import { Link, useLocation, useSearchParams } from "react-router";

import { OVERVIEW_NAV, type NavItem } from "@/components/shell/nav";
import { cn } from "@/lib/utils";

export type Workflow = "overview" | "activity" | "plan";

const ITEMS: Record<Workflow, NavItem[]> = {
  overview: OVERVIEW_NAV,
  activity: [],
  plan: [],
};

export function hasWorkflowTabs(workflow: Workflow): boolean {
  return ITEMS[workflow].length > 1;
}

/** The name of a secondary view (Insights, Bills and payees). The first view is the page
 * itself, so it adds no name. */
export function secondaryViewLabel(workflow: Workflow, pathname: string): string | undefined {
  const index = ITEMS[workflow].findIndex((item) => item.to === pathname);
  return index > 0 ? ITEMS[workflow][index]?.label : undefined;
}

/** Keeps secondary capabilities inside their money job instead of promoting them
 * to the global rail. Routes, not tab panels, so links with a tab affordance. The
 * marker is an underline: a filled chip would compete with the page's primary action. */
export function WorkflowNav({ workflow }: { workflow: Workflow }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  return (
    <nav
      className="flex flex-wrap items-center gap-1"
      aria-label={`${workflow} views`}
    >
      {ITEMS[workflow].map((item) => {
        const Icon = item.icon;
        const active = pathname === item.to;
        const overviewParams = new URLSearchParams();
        if (workflow === "overview") {
          for (const key of ["asOf", "period"]) {
            const value = params.get(key);
            if (value) overviewParams.set(key, value);
          }
        }
        const to = overviewParams.size > 0 ? `${item.to}?${overviewParams}` : item.to;
        return (
          <Link
            to={to}
            className={cn(
              "focus-ring inline-flex items-center gap-1.5 rounded-sm border-b-2 border-transparent px-3 py-2 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground active:text-foreground",
              active && "border-primary text-foreground",
            )}
            aria-current={active ? "page" : undefined}
            key={item.to}
          >
            <Icon className="hidden size-4 sm:block" aria-hidden="true" />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
