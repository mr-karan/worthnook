import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { Bar, BarChart, Cell, LabelList, Rectangle, XAxis, YAxis, type BarShapeProps } from "recharts";

import { type MerchantsReport, useMerchantsReport } from "@/api/reports_merchants";
import { Panel } from "@/components/Panel";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { fmtCents, fmtCompact } from "@/lib/money";
import { formatPeriodRange } from "../overview/periodDates";
import { payeeSpendingUrl } from "./merchants";
import type { InsightsSectionProps } from "./types";
import { EvidenceTrigger } from "./EvidenceTrigger";

const chartConfig = {
  spendingCents: { label: "Spending", color: "var(--chart-1)" },
  other: { label: "Other payees", color: "color-mix(in oklab, var(--chart-1) 35%, var(--muted))" },
} satisfies ChartConfig;

const ROW_HEIGHT = 30;
/** Phone labels stay short so the bar track keeps its room. */
const LABEL_CHARS = { compact: 14, wide: 26 } as const;

interface MerchantBarBase {
  tick: string;
  label: string;
  spendingCents: number;
  count: number;
  share: number;
}

type MerchantPayeeBar = MerchantBarBase & { kind: "payee"; href: string };
type MerchantBar = MerchantPayeeBar | (MerchantBarBase & { kind: "other"; href: null });

function isMerchantBar(value: unknown): value is MerchantBar {
  return typeof value === "object" && value !== null && "href" in value && "spendingCents" in value;
}

function payeeLabel(payeeName: string | null): string {
  return payeeName ?? "No payee";
}

function truncate(label: string, chars: number): string {
  return label.length > chars ? `${label.slice(0, chars - 1)}…` : label;
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function bars(report: MerchantsReport, range: { startDate: string; endDate: string }, chars: number): MerchantBar[] {
  const rows: MerchantBar[] = report.merchants.map((row) => ({
    tick: truncate(payeeLabel(row.payeeName), chars), label: payeeLabel(row.payeeName), spendingCents: row.spendingCents, count: row.count, share: row.share,
    href: payeeSpendingUrl(range, row.payeeName), kind: "payee",
  }));
  if (report.otherMerchants.payeeCount > 0) {
    rows.push({
      tick: `${report.otherMerchants.payeeCount} others`,
      label: `${report.otherMerchants.payeeCount} other payees`, spendingCents: report.otherMerchants.spendingCents,
      count: report.otherMerchants.count, share: report.otherMerchants.share,
      href: null, kind: "other",
    });
  }
  return rows;
}

function MerchantEvidence({ rows, range, compact }: {
  rows: MerchantBar[];
  range: { startDate: string; endDate: string };
  compact: boolean;
}) {
  const payees = rows.filter((row): row is MerchantPayeeBar => row.kind === "payee");
  if (payees.length === 0) return null;
  const links = (
    <ul className="flex flex-col divide-y">
      {payees.map((row) => (
        <li key={row.label}>
          <Link
            to={row.href}
            aria-label={`${row.label}, ${fmtCents(row.spendingCents)} spending, ${formatPeriodRange(range.startDate, range.endDate)}. Open Activity.`}
            className="flex items-baseline justify-between gap-3 py-2 text-sm hover:underline"
          >
            <span>{row.label}</span>
            <strong className="tabular-nums">{fmtCents(row.spendingCents)}</strong>
          </Link>
        </li>
      ))}
    </ul>
  );
  return compact ? links : (
    <Collapsible className="rounded-lg border px-3 py-2">
      <EvidenceTrigger>Payee evidence</EvidenceTrigger>
      <CollapsibleContent><div className="pt-2">{links}</div></CollapsibleContent>
    </Collapsible>
  );
}

function TooltipBox({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-32 gap-1 rounded-xl bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg ring-1 ring-foreground/5">
      {children}
    </div>
  );
}

/** Bars, not a treemap: phone-width treemap tiles cannot hold a payee name. */
function MerchantBars({ rows }: { rows: MerchantBar[] }) {
  const navigate = useNavigate();

  return (
    <ChartContainer config={chartConfig} className="aspect-auto w-full" style={{ height: rows.length * ROW_HEIGHT + 8 }}
      role="group" aria-label="Spending by payee">
      <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 0 }}>
        <XAxis type="number" dataKey="spendingCents" hide />
        <YAxis type="category" dataKey="tick" width="auto" tickLine={false} axisLine={false} interval={0}
          tick={{ fill: "var(--muted-foreground)" }} />
        <ChartTooltip cursor={false} content={({ active, payload }) => {
          const row = payload?.[0]?.payload;
          if (!active || !isMerchantBar(row)) return null;
          return (
            <TooltipBox>
              <span className="font-medium">{row.label}</span>
              <span className="font-mono tabular-nums">{fmtCents(row.spendingCents)} spending</span>
              <span className="text-muted-foreground">
                {percent(row.share)} of payee spending · {row.count} {row.count === 1 ? "transaction" : "transactions"}
              </span>
            </TooltipBox>
          );
        }} />
        <Bar dataKey="spendingCents" radius={3} barSize={18}
          onClick={(_, index) => {
            const row = rows[index];
            if (row?.kind === "payee") void navigate(row.href);
          }}
          shape={(props: BarShapeProps) => {
            const row = rows[props.originalDataIndex];
            return <g data-slot={row?.kind === "other" ? "merchant-other-bar" : "merchant-payee-bar"}><Rectangle {...props} /></g>;
          }}>
          {rows.map((row) => (
            <Cell
              key={row.label}
              fill={row.kind === "other" ? "var(--color-other)" : "var(--color-spendingCents)"}
              className={row.kind === "payee" ? "cursor-pointer" : undefined}
            />
          ))}
          <LabelList dataKey="spendingCents" position="right" className="fill-foreground"
            formatter={(value: unknown) => typeof value === "number" ? fmtCompact(value) : ""} />
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

/** Bars plus "Other payees" minus the listed credits equal the period's net spending. */
export function MerchantConcentration({ period }: InsightsSectionProps) {
  const query = useMerchantsReport(period.startDate, period.endDate);
  const report = query.data;
  const compact = useMediaQuery("(max-width: 639px)");
  const chars = compact ? LABEL_CHARS.compact : LABEL_CHARS.wide;
  return (
    <Panel title="Top payees">
      {query.isError ? (
        <ErrorState title="Could not load payees." message={query.error.message} onRetry={() => void query.refetch()} />
      ) : query.isLoading || !report ? (
        <Skeleton className="h-72 w-full" />
      ) : report.merchants.length === 0 && report.netCredits.length === 0 ? (
        <p className="text-sm text-muted-foreground">No spending with a payee in this period.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {report.merchants.length > 0 ? (
            compact
              ? <MerchantEvidence rows={bars(report, period, chars)} range={period} compact />
              : <>
                <MerchantBars rows={bars(report, period, chars)} />
                <MerchantEvidence rows={bars(report, period, chars)} range={period} compact={false} />
              </>
          ) : null}
          <MerchantNotes report={report} range={period} />
        </div>
      )}
    </Panel>
  );
}

function MerchantNotes({ report, range }: { report: MerchantsReport; range: { startDate: string; endDate: string } }) {
  const fresh = report.merchants.filter((row) => row.isNew);
  const otherNew = report.otherMerchants.newPayeeCount;
  return (
    <>
      {fresh.length > 0 || otherNew > 0 ? (
        <section className="flex flex-col gap-2" aria-label="New this period">
          <h3 className="text-sm font-medium">New this period</h3>
          <div className="flex flex-wrap gap-1.5">
            {fresh.map((row) => (
              <Badge key={payeeLabel(row.payeeName)} variant="outline"
                render={<Link
                  to={payeeSpendingUrl(range, row.payeeName)}
                  aria-label={`${payeeLabel(row.payeeName)}, ${fmtCents(row.spendingCents)} spending, ${formatPeriodRange(range.startDate, range.endDate)}. Open Activity.`}
                />}>
                {payeeLabel(row.payeeName)}
              </Badge>
            ))}
            {otherNew > 0 ? <Badge variant="secondary">+{otherNew} more</Badge> : null}
          </div>
        </section>
      ) : null}
      {report.netCredits.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Net refunds reduce spending:{" "}
          {report.netCredits.map((row, index) => (
            <span key={payeeLabel(row.payeeName)}>
              {index > 0 ? ", " : null}
              <Link
                className="underline underline-offset-4 hover:text-foreground"
                to={payeeSpendingUrl(range, row.payeeName)}
                aria-label={`${payeeLabel(row.payeeName)}, ${fmtCents(row.creditCents)} net refund, ${formatPeriodRange(range.startDate, range.endDate)}. Open Activity.`}
              >
                {payeeLabel(row.payeeName)}
              </Link>{" "}
              {fmtCents(row.creditCents)}
            </span>
          ))}
          .
        </p>
      ) : null}
    </>
  );
}
