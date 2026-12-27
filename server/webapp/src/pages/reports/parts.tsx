import { useState } from "react";
import { Link } from "react-router";

import { fmtExact, moneyColumn } from "@/lib/money";

export const panel = "grid min-w-0 content-start gap-3 rounded-2xl border bg-card p-[clamp(1rem,2cqi,1.5rem)]";
export const link = "focus-ring inline-flex items-center rounded-sm font-semibold text-primary hover:underline active:opacity-75";

/** Rows in the order given, the first `show` of them until expanded. `detail` stands before each amount. */
export function Ranking({ title, rows, show = 5, column = moneyColumn }: {
  title: string; rows: { name: string; cents: number; detail?: string | null; to: string | null }[]; show?: number; column?: typeof moneyColumn;
}) {
  const max = Math.max(1, ...rows.map(row => Math.abs(row.cents)));
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? rows : rows.slice(0, show);
  const amount = column(visible.map(row => row.cents));
  const items = visible.map((row, i) => {
    const content = <>
      <span className="flex flex-wrap justify-between gap-x-2"><span className="wrap-anywhere">{row.name}</span><span className="ms-auto flex flex-wrap justify-end gap-x-3 tabular-nums">
        {row.detail ? <span className="text-muted-foreground">{row.detail}</span> : null}
        <strong className="wrap-anywhere" title={fmtExact(row.cents)}>{amount(row.cents)}</strong>
      </span></span>
      <span className="h-1.5 rounded-full bg-muted"><span className={row.cents < 0 ? "block h-full rounded-full bg-money-in" : "block h-full rounded-full bg-primary"}
        style={{ inlineSize: Math.abs(row.cents) / max * 100 + "%" }} /></span>
    </>;
    return row.to ? <Link key={i} className="focus-ring grid gap-2 rounded py-2 hover:underline active:opacity-75" to={row.to}>{content}</Link>
      : <div key={i} className="grid gap-2 py-2">{content}</div>;
  });
  return <section className={panel}>
    <h2 className="sheet-title">{title}</h2>
    <div className="grid gap-1 text-sm">{items.slice(0, show)}</div>
    {!items.length && <p className="text-sm text-muted-foreground">No net spending recorded.</p>}
    {rows.length > show && <details className="text-sm" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className={link + " cursor-pointer"}>{expanded ? "Show fewer" : `Show ${rows.length - show} more`}</summary>
      {items.slice(show)}
    </details>}
  </section>;
}
