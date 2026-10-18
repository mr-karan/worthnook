import type { ReactNode } from "react";
import { ArrowUp } from "lucide-react";

import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtCents, fmtCentsSigned } from "@/lib/money";
import { cn } from "@/lib/utils";

/** A change keeps an explicit plus, so "more" and "less" never rest on colour. */
export function fmtChange(cents: number): string {
  return cents > 0 ? `+${fmtCents(cents)}` : fmtCentsSigned(cents);
}

/** A gain of money wears money-in with an up arrow; a fall stays ink with its minus sign. */
export function ChangeFigure({ cents }: { cents: number }) {
  if (cents <= 0) return <>{fmtChange(cents)}</>;
  return (
    <span className="inline-flex items-baseline gap-1 text-money-in">
      <ArrowUp className="size-[0.7em] self-center" aria-hidden="true" />
      {fmtChange(cents)}
    </span>
  );
}

export function fmtShare(share: number | null): string {
  if (share === null) return "";
  const percent = share * 100;
  return `${percent > 0 && percent < 0.1 ? "<0.1" : percent.toFixed(1)}%`;
}

export const EYEBROW = "text-xs font-semibold tracking-[0.07em] text-muted-foreground uppercase";

export function Stat({ label, children, caption }: { label: string; children: ReactNode; caption?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-b py-3 first:pt-0 last:border-b-0">
      <dt className={EYEBROW}>{label}</dt>
      <dd className="figure text-2xl font-light tabular-nums">{children}</dd>
      {caption ? <dd className="text-sm text-muted-foreground">{caption}</dd> : null}
    </div>
  );
}

export function ReportLayout({ label, chart, stats, table, className }: {
  label: string; chart: ReactNode; stats?: ReactNode; table?: ReactNode; className?: string;
}) {
  return (
    <section aria-label={label} className={cn("flex min-w-0 flex-col gap-8", className)}>
      <div className={cn("grid min-w-0 gap-8", stats && "lg:grid-cols-[minmax(0,1fr)_16rem]")}>
        <div className="min-w-0">{chart}</div>
        {stats ? <dl className="flex flex-col lg:border-l lg:pl-8">{stats}</dl> : null}
      </div>
      {table}
    </section>
  );
}

interface QueryLike<T> {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => unknown;
}

/** Loading, failure and data, kept distinct: a failed read is never zero. */
export function ReportQuery<T>({ query, title, children }: { query: QueryLike<T>; title: string; children: (data: T) => ReactNode }) {
  if (query.isError) {
    return <ErrorState title={`Could not load ${title}.`} message={query.error?.message} onRetry={() => void query.refetch()} />;
  }
  if (query.isLoading || query.data === undefined) {
    return <Skeleton className="h-96 w-full" aria-label={`Loading ${title}`} aria-busy="true" />;
  }
  return <>{children(query.data)}</>;
}

export interface LegendItem { label: string; swatch: ReactNode }

/** Every series is also named in the tooltip, so a swatch is never the only signal. */
export function SeriesLegend({ items }: { items: LegendItem[] }) {
  return (
    <ul aria-label="Chart series" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">{item.swatch}{item.label}</li>
      ))}
    </ul>
  );
}

export function BoxSwatch({ colour }: { colour: string }) {
  return <span aria-hidden="true" className="size-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: colour }} />;
}
