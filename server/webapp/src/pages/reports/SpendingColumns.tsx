import { cn } from "cn";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { fmtCompact, roundedColumn } from "@/lib/money";
import { formatPeriodDate } from "@/pages/overview/periodDates";
import { formatRegisterDate, monthHeaderLabel } from "@/pages/transactions/filters";
import { columnScale } from "./columns";
import { panel } from "./parts";

interface Column { startDate: string; endDate: string; spendingCents: number; count: number; to: string | null }

/** Spending in time order, one column a day or month. Each opens its transactions. */
export function SpendingColumns({ columns, byDay }: { columns: Column[]; byDay: boolean }) {
  const [shown, setShown] = useState<number | null>(null);
  const touched = useRef<number | null | undefined>(undefined);
  const values = columns.map((column) => column.spendingCents);
  const amount = roundedColumn(values);
  const { limit, ticks } = columnScale(values);
  const cut = columns.filter((column) => Math.abs(column.spendingCents) > limit);
  const name = (column: Column) => byDay ? formatPeriodDate(column.startDate) : monthHeaderLabel(column.startDate);
  // A cut column reaches past the scale, so it is never as tall as one that fits.
  const reach = (value: number) => Math.min(Math.abs(value), Math.abs(value) > limit ? limit * 1.2 : limit);
  const above = Math.max(0, ...values.filter((value) => value > 0).map(reach));
  const below = Math.max(0, ...values.filter((value) => value < 0).map(reach));
  const height = (value: number) => value / (above + below || 1) * 100 + "%";
  const lines = [...ticks.filter((tick) => tick <= below).map((tick) => -tick), 0, ...ticks.filter((tick) => tick <= above)];
  /** Centred on its column. Within `edge` percent of an end it slides inwards, so it never leaves the chart. */
  const beside = (index: number, edge: number) => {
    const at = (index + 0.5) / columns.length * 100;
    return { left: `${at}%`, transform: `translateX(-${at < edge || at > 100 - edge ? at : 50}%)` };
  };
  const labels = (most: number) => {
    const step = Math.ceil(columns.length / most);
    return columns.map(({ startDate }, i) => {
      if (i % step) return null;
      const [part, whole] = byDay ? [{ day: "numeric" }, { month: "short" }] as const : [{ month: "short" }, { year: "numeric" }] as const;
      const under = formatRegisterDate(startDate, whole);
      return { text: formatRegisterDate(startDate, part), under: i && under === formatRegisterDate(columns[i - step]!.startDate, whole) ? null : under };
    });
  };
  const [few, many] = [labels(7), labels(20)];
  const current = shown === null ? null : columns[shown]!;

  return <section className={panel}>
    <h2 className="sheet-title">{byDay ? "Days" : "Months"}</h2>
    {cut.length ? <p className="text-sm text-muted-foreground">
      {cut.length === 1 ? "One column is" : `${cut.length} columns are`} cut short so the others stay readable: {cut.map((column) => `${name(column)}, ${amount(column.spendingCents)}`).join("; ")}.
    </p> : null}
    <div className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-2 text-xs text-muted-foreground tabular-nums" onPointerLeave={() => setShown(null)}>
      <div className="relative mt-12 h-52" aria-hidden="true">
        {lines.map((line) => <span key={line} className="absolute end-0 translate-y-1/2" style={{ bottom: height(line + below) }}>{fmtCompact(line)}</span>)}
      </div>
      <div className="overflow-x-auto overscroll-x-contain overflow-y-hidden pbe-1">
        <div className="px-3" style={{ minInlineSize: columns.length * 0.75 + "rem" }}>
          <div className="relative mt-12 h-52">
            {lines.map((line) => <span key={line} aria-hidden="true" className={cn("absolute inset-x-0 border-t [border-top-style:var(--grid-line)] border-(--grid-ink)", line === 0 && "border-muted-foreground/60")} style={{ bottom: height(line + below) }} />)}
            <ol className="absolute inset-0 grid auto-cols-fr grid-flow-col">
              {columns.map((column, i) => {
                const { spendingCents: value, count, to } = column;
                const label = count ? `${name(column)}: ${amount(value)}, ${transactions(count)}` : `${name(column)}: no spending`;
                const isCut = Math.abs(value) > limit;
                const bar = value ? <span aria-hidden="true" data-slot="column" className={cn("absolute inset-x-0 mx-auto w-(--column-width) max-w-(--column-most) min-h-0.5 overflow-hidden", value < 0 ? "rounded-b-(--column-corner) bg-money-in" : "rounded-t-(--column-corner) bg-primary")}
                  style={{ height: height(reach(value)), bottom: height(value < 0 ? below - reach(value) : below) }}>
                  {isCut ? <span data-slot="cut" className={cn("absolute -inset-x-1 h-1.5 -skew-y-12 bg-card", value < 0 ? "bottom-[10%]" : "top-[10%]")} /> : null}
                </span> : null;
                return <li key={column.startDate} className="relative" onPointerEnter={(event) => { if (event.pointerType !== "touch") setShown(i); }}>
                  {to ? <Link to={to} aria-label={label}
                    className={cn("absolute inset-0 min-w-0! rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", shown === i && "bg-muted")}
                    onFocus={() => setShown(i)} onBlur={() => setShown(null)}
                    // On a phone a column is narrower than a fingertip, so the first tap shows the figure and the next one opens it.
                    onPointerDown={(event) => { touched.current = event.pointerType === "touch" ? shown : undefined; }}
                    onClick={(event) => {
                      if (touched.current !== undefined && touched.current !== i) { event.preventDefault(); setShown(i); }
                      touched.current = undefined;
                    }}>{bar}</Link>
                    : <><span className="sr-only">{label}</span>{bar}</>}
                </li>;
              })}
            </ol>
            {cut.length === 1 ? <span aria-hidden="true" className="pointer-events-none absolute bottom-full mbe-1 font-semibold whitespace-nowrap text-foreground" style={beside(columns.indexOf(cut[0]!), 10)}>{fmtCompact(cut[0]!.spendingCents)}</span> : null}
            {current ? <span data-slot="column-value" aria-hidden="true" className="pointer-events-none absolute bottom-full z-raised mbe-1 grid rounded-lg bg-foreground px-3 py-1 whitespace-nowrap text-background" style={beside(shown!, 33)}>
              <strong className="text-sm">{amount(current.spendingCents)}</strong>
              <span>{name(current)} · {current.count ? transactions(current.count) : "no spending"}</span>
            </span> : null}
          </div>
          {([["@2xl/page:hidden", few], ["hidden @2xl/page:grid", many]] as const).map(([when, texts]) => <div key={when} aria-hidden="true" className={cn("mt-1 grid h-8 auto-cols-fr grid-flow-col", when)}>
            {texts.map((text, i) => <span key={i} className="relative">{text ? <span className="absolute left-1/2 grid -translate-x-1/2 text-center leading-4 whitespace-nowrap">
              {text.text}{text.under ? <span>{text.under}</span> : null}</span> : null}</span>)}
          </div>)}
        </div>
      </div>
    </div>
  </section>;
}

export const transactions = (count: number) => `${count} ${count === 1 ? "transaction" : "transactions"}`;
