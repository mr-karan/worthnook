import { useState } from "react";
import { Link } from "react-router";

import { useReport, type Forecast } from "@/api/reports";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { shortDate } from "@/lib/dates";
import { currencySymbol, fmtCents, fmtCompact, parseMajorUnits } from "@/lib/money";
import { formatPeriodDate } from "../overview/periodDates";

const paths = {
  current: { label: "Current plan", color: "var(--foreground)", dash: "5 4" },
  extra: { label: "With extra cost", color: "var(--money-out)", dash: "2 4" },
  adjusted: { label: "With cost and cut", color: "var(--money-in)", dash: undefined },
};

export function ForecastPanel() {
  const [months, setMonths] = useState("6");
  const [values, setValues] = useState({ everydayCents: "", extraCents: "", cutCents: "" });
  const [params, setParams] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const query = useReport("forecast", { ...params, months });
  const fields = { everydayCents: "Everyday spending", extraCents: "Extra cost", cutCents: "Cut everyday spending by" };
  const changed = Object.entries(values).some(([key, raw]) => String(parseMajorUnits(raw || "0", { allowZero: true })) !== (params[key] ?? "0"));
  return <>
    <form className="grid gap-3 rounded-2xl border bg-card p-4" onSubmit={e => {
      e.preventDefault();
      const next: Record<string, string> = {};
      for (const [key, raw] of Object.entries(values)) {
        const cents = parseMajorUnits(raw || "0", { allowZero: true });
        if (cents === null) return setError("Use a positive amount or zero for each assumption.");
        next[key] = String(cents);
      }
      if (Number(next.cutCents) > Number(next.everydayCents)) return setError("Enter enough everyday spending to cover the cut.");
      setError("");
      setParams(next);
    }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="sheet-title">Monthly assumptions</h2>
        <NativeSelect value={months} onChange={e => setMonths(e.target.value)} aria-label="Forecast length">
          {["3", "6", "12"].map(n => <NativeSelectOption key={n} value={n}>{n} months</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <p className="text-sm text-muted-foreground">Scheduled bills and deposits are included. Enter other spending, then try a change like higher rent and a cut to dining out.</p>
      <div className="flex flex-wrap items-end gap-3">
        {(Object.keys(fields) as (keyof typeof fields)[]).map(key => <label key={key} className="grid min-w-0 flex-1 basis-40 gap-1 text-sm font-medium">
          {fields[key]} ({currencySymbol()})
          <Input inputMode="decimal" value={values[key]} placeholder="0" onChange={e => { setError(""); setValues({ ...values, [key]: e.target.value }); }} />
        </label>)}
        <Button type="submit" disabled={query.isFetching || !changed}>Compare</Button>
      </div>
      {error && <p role="alert" className="text-sm text-money-out">{error}</p>}
    </form>
    {query.isError ? <ErrorState title="Could not forecast balances." message={query.error.message} onRetry={() => void query.refetch()} /> :
      !query.data ? <Skeleton className="h-72" /> : <Chart key={JSON.stringify([months, params])} data={query.data} changed={changed} />}
  </>;
}

function Chart({ data, changed }: { data: Forecast; changed: boolean }) {
  const end = data.paths[0].points.length;
  const [selected, setSelected] = useState(end);
  const series = data.paths.filter((p, i) => i === 0 || p.differenceCents !== data.paths[i - 1].differenceCents);
  const overlaps = new Set(series.map(p => p.differenceCents)).size < series.length;
  const balances = series.map(path => [data.openingCents, ...path.points.map(p => p.balanceCents)]);
  const max = Math.max(...balances.flat()), min = Math.min(...balances.flat());
  const y = (n: number) => max === min ? 80 : 150 - (n - min) / (max - min) * 140;
  const x = (i: number) => 6 + 588 * i / end;
  const date = selected === 0 ? data.today : data.paths[0].points[selected - 1].date;
  return <section className="grid gap-4 rounded-2xl border bg-card p-[clamp(1rem,2cqi,1.5rem)]">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="sheet-title">Cash less card debt</h2>
      <p className="text-sm text-muted-foreground">{changed ? "Compare to update the chart" : "Today · " + fmtCents(data.openingCents)}</p>
    </div>
    {!data.hasIncome && <Link to="/accounts?view=calendar" className="focus-ring rounded-lg bg-warning-soft p-3 text-sm underline active:opacity-75">No income scheduled. Review cash flow.</Link>}
    <div className="grid grid-cols-[auto_1fr] items-stretch gap-2">
      <div className="flex flex-col justify-between py-1 text-xs tabular-nums text-muted-foreground">
        <span>{fmtCompact(max)}</span><span>{fmtCompact(min)}</span>
      </div>
      <div className="grid min-w-0">
        <svg viewBox="0 0 600 160" preserveAspectRatio="none" className="col-start-1 row-start-1 h-44 w-full" aria-hidden="true">
          {[10, 80, 150].map(v => <path key={v} d={"M0 " + v + "h600"} stroke="var(--border)" />)}
          {min < 0 && max > 0 && <path d={"M0 " + y(0) + "h600"} stroke="var(--money-out)" strokeDasharray="3 3" />}
          <path d={"M" + x(selected) + " 0v160"} stroke="var(--muted-foreground)" />
          {series.map(({ kind }, i) => <polyline key={kind} fill="none" points={balances[i].map((n, j) => x(j) + "," + y(n)).join(" ")}
            vectorEffect="non-scaling-stroke" strokeWidth="2.5" strokeDasharray={paths[kind].dash} stroke={paths[kind].color} />)}
        </svg>
        <div className="col-start-1 row-start-1 flex justify-between px-[1%] [&>button:first-child]:flex-[0.5] [&>button:last-child]:flex-[0.5]">
          {balances[0].map((_, i) => <button type="button" className="focus-ring flex-1 cursor-pointer rounded hover:bg-primary/5 active:bg-primary/10"
            key={i} aria-label={i ? formatPeriodDate(data.paths[0].points[i - 1].date) : "Today"} aria-pressed={selected === i} onClick={() => setSelected(i)} />)}
        </div>
        <div className="flex justify-between text-xs text-muted-foreground"><span>Today</span>{data.paths[0].points.map((p, i) => (i + 1) % Math.max(1, end / 3) === 0 &&
            <span key={p.date}>{shortDate(p.date)}</span>)}</div>
      </div>
    </div>
    <div className="flex items-center gap-3">
      <input className="focus-ring min-h-7 min-w-0 flex-1 cursor-pointer accent-primary active:opacity-80" aria-label="Inspect month" type="range" value={selected}
        aria-valuetext={formatPeriodDate(date)} min={0} max={end} onChange={e => setSelected(Number(e.target.value))} />
      <strong className="text-sm tabular-nums">{formatPeriodDate(date)}</strong>
    </div>
    <div aria-live="polite" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
      {series.map((p, i) => <div key={p.kind} className="grid gap-1 rounded-xl bg-muted/60 p-3 text-sm tabular-nums">
        <span className="flex items-center gap-2 font-medium"><svg width="28" height="6" aria-hidden="true"><path d="M0 3h28" stroke={paths[p.kind].color} strokeDasharray={paths[p.kind].dash} strokeWidth="3" /></svg>{p.kind === "adjusted" && series.length === 2 ? "After the cut" : paths[p.kind].label}</span>
        <strong className="wrap-anywhere text-lg">{fmtCents(balances[i][selected])}</strong>
        <span className={p.lowCents < 0 ? "text-money-out" : "text-muted-foreground"}>Low of {fmtCents(p.lowCents)} on {shortDate(p.lowDate)}</span>
        <span className="text-muted-foreground">{p.kind === "current" ? "Baseline" : fmtCents(p.differenceCents) + " difference at end"}</span>
      </div>)}
    </div>
    {overlaps && <p className="text-sm">The spending cut fully offsets the extra cost. Those balances match the current plan.</p>}
    <p className="text-sm text-muted-foreground">Uses active accounts, dated entries and schedules. Each month’s extra spending comes out up front, starting today. The low includes days between chart points. No money moves.</p>
  </section>;
}
