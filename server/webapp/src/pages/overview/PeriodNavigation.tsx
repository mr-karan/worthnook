import { Link, useLocation, useSearchParams } from "react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";

import type { OverviewResponse } from "@/api/overview";
import { Button, buttonVariants } from "@/components/ui/button";
import { useEffect } from "react";
import { formatPeriodDate, formatPeriodRange } from "./periodDates";

export function PeriodNavigation({ period }: { period?: OverviewResponse["period"] }) {
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (!params.has("period")) return;
    const next = new URLSearchParams(params);
    next.delete("period");
    setParams(next, { replace: true });
  }, [params, setParams]);
  const { pathname, hash } = useLocation();
  function target(asOf: string | null) {
    const next = new URLSearchParams(params);
    next.delete("period");
    if (asOf) next.set("asOf", asOf);
    else next.delete("asOf");
    return { pathname, search: next.toString(), hash };
  }
  return (
    <nav className="flex flex-wrap items-center gap-3" aria-label="Month">
      <div className="flex flex-1 items-center gap-3">
        {period ? (
          <span className="font-heading text-lg font-bold tracking-[-0.02em] tabular-nums sm:text-xl">
            {formatPeriodRange(period.startDate, period.cycleEnd)}
            <span className="block font-sans text-xs font-medium tracking-normal text-muted-foreground">Through {formatPeriodDate(period.endDate)}</span>
          </span>
        ) : null}
        <div className="ms-auto flex items-center gap-1">
          {period ? (
            <Link
              to={target(period.previousAsOf)}
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
              aria-label="Previous month"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </Link>
          ) : (
            <Button variant="ghost" size="icon-sm" disabled aria-label="Previous month">
              <ChevronLeft aria-hidden="true" />
            </Button>
          )}
          <Link
            to={target(null)}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
            aria-current={period?.isCurrent ? "date" : undefined}
          >
            This month
          </Link>
          {period?.nextAsOf ? (
            <Link
              to={target(period.nextAsOf)}
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
              aria-label="Next month"
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          ) : (
            <Button variant="ghost" size="icon-sm" disabled aria-label="Next month">
              <ChevronRight aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </nav>
  );
}
