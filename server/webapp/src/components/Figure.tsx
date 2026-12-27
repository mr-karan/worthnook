import { createContext, useContext } from "react";
import { currencyMinorDigits, fmtCents, fmtExact } from "@/lib/money";
import { cn } from "cn";
import { splitMinorDigits } from "@/pages/transactions/registerFormat";

type Columns = Partial<Record<"amount" | "assigned" | "activity" | "available", (cents: number) => string>>;
export const MoneyColumns = createContext<Columns>({});

export function ColumnAmount({ cents, column = "amount" }: { cents: number; column?: keyof Columns }) {
  const format = useContext(MoneyColumns)[column] ?? fmtCents;
  return format(cents);
}

export function Figure({ cents, className }: { cents: number; className?: string }) {
  const value = fmtCents(cents);
  const { whole, fraction } = splitMinorDigits(value, currencyMinorDigits());
  return (
    <span data-slot="figure" title={fmtExact(cents)} className={cn("figure max-w-full wrap-anywhere whitespace-normal",
      whole.length > 10 && "text-[calc(clamp(1rem,0.75rem+2.5cqi,1em)*var(--figure-scale))]", className)}>
      {whole}
      {fraction ? <span className="ms-[0.04em] align-[0.6em] text-[0.45em] tracking-normal opacity-70">{fraction}</span> : null}
    </span>
  );
}
