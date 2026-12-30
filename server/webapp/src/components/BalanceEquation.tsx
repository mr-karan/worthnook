import { Fragment } from "react";

import { fmtCents } from "@/lib/money";
import { cn } from "cn";

export interface EquationTerm {
  label: string;
  cents: number;
  operator?: "+" | "−";
  tone?: string;
}

/** Every term is a server figure. */
export function BalanceEquation({ terms, result, size, label }: {
  terms: EquationTerm[];
  result: EquationTerm;
  size: "stat" | "inline";
  label: string;
}) {
  if (size === "inline") {
    return (
      <p aria-label={label} data-slot="balance-equation" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-current/80">
        {terms.map((term) => (
          <Fragment key={term.label}>
            {term.operator ? <Operator symbol={term.operator} /> : null}
            <span className="wrap-anywhere">{term.label} <span className={cn("font-semibold whitespace-nowrap tabular-nums", term.tone)}>{fmtCents(term.cents)}</span></span>
          </Fragment>
        ))}
        <Operator symbol="=" />
        <span className="wrap-anywhere">{result.label} <span className={cn("font-semibold whitespace-nowrap tabular-nums", result.tone)}>{fmtCents(result.cents)}</span></span>
      </p>
    );
  }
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
        {phoneOperator ? <span className="me-1.5 sm:hidden">{phoneOperator}</span> : null}
        {term.label}
      </span>
      <span className={cn("figure text-xl whitespace-nowrap sm:text-3xl", term.tone)}>{fmtCents(term.cents)}</span>
    </div>
  );
}

function Operator({ symbol, stat = false }: { symbol: string; stat?: boolean }) {
  return (
    <span className={cn(stat ? "figure pb-0.5 text-2xl text-muted-foreground sm:text-3xl" : "text-current/80")}>
      {` ${symbol} `}
    </span>
  );
}
