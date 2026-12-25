import { currencyMinorDigits, fmtCentsSigned } from "@/lib/money";
import { cn } from "cn";
import { splitMinorDigits } from "@/pages/transactions/registerFormat";

export function Figure({ cents, className }: { cents: number; className?: string }) {
  const value = fmtCentsSigned(cents);
  const { whole, fraction } = splitMinorDigits(value, currencyMinorDigits());
  return (
    <span data-slot="figure" title={value} className={cn("figure max-w-full wrap-anywhere whitespace-normal",
      whole.length > 10 && "text-[clamp(1rem,0.75rem+2.5cqi,1em)]", className)}>
      {whole}
      {fraction ? <span className="ms-[0.04em] align-[0.6em] text-[0.45em] tracking-normal opacity-70">{fraction}</span> : null}
    </span>
  );
}
