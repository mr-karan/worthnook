import { Fragment } from "react";

import { fmtCentsSigned } from "@/lib/money";
import { cn } from "@/lib/utils";

export interface EquationTerm {
  label: string;
  cents: number;
  operator?: "+" | "−";
  tone?: string;
}

/** A balance written as its arithmetic, e.g. Cleared + Uncleared = Working. Every
 *  term is a server figure; `stat` sets terms as a stat row, `inline` as one caption line. */
export function BalanceEquation({ terms, result, size, label }: {
  terms: EquationTerm[];
  result: EquationTerm;
  size: "stat" | "inline";
  label: string;
}) {
  if (size === "inline") {
    return (
      <p aria-label={label} data-slot="balance-equation" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-muted-foreground">
        {terms.map((term) => (
          <Fragment key={term.label}>
            {term.operator ? <Operator symbol={term.operator} /> : null}
            <span className="whitespace-nowrap">{term.label} <span className={cn("tabular-nums text-foreground", term.tone)}>{fmtCentsSigned(term.cents)}</span></span>
          </Fragment>
        ))}
        <Operator symbol="=" />
        <span className="whitespace-nowrap">{result.label} <span className={cn("font-medium tabular-nums text-foreground", result.tone)}>{fmtCentsSigned(result.cents)}</span></span>
      </p>
    );
  }
  // A phone sets the sum as a column with a rule above the total; wider screens as one line of stats.
  return (
    <div role="group" aria-label={label} data-slot="balance-equation"
      className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-end sm:gap-x-5 sm:gap-y-3">
      {terms.map((term) => (
        <Fragment key={term.label}>
          {term.operator ? <span className="hidden sm:inline"><Operator symbol={term.operator} stat /></span> : null}
          <StatTerm term={term} />
        </Fragment>
      ))}
      <span className="hidden sm:inline"><Operator symbol="=" stat /></span>
      <StatTerm term={{ ...result, operator: undefined }} total />
    </div>
  );
}

function StatTerm({ term, total = false }: { term: EquationTerm; total?: boolean }) {
  const phoneOperator = total ? "=" : term.operator;
  return (
    <div className={cn("flex items-baseline justify-between gap-3 sm:flex-col sm:items-start sm:gap-1.5",
      total && "border-t border-foreground/70 pt-1 sm:border-0 sm:pt-0")}>
      <span className="eyebrow">
        {phoneOperator ? <span className="mr-1.5 sm:hidden">{phoneOperator}</span> : null}
        {term.label}
      </span>
      <span className={cn("figure text-xl sm:text-3xl", term.tone)}>{fmtCentsSigned(term.cents)}</span>
    </div>
  );
}

function Operator({ symbol, stat = false }: { symbol: string; stat?: boolean }) {
  return (
    <span className={cn("text-muted-foreground", stat && "figure pb-0.5 text-2xl sm:text-3xl")}>
      {` ${symbol} `}
    </span>
  );
}
