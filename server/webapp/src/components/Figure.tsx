import { currencyMinorDigits, fmtCentsSigned } from "@/lib/money";
import { cn } from "@/lib/utils";
import { splitMinorDigits } from "@/pages/transactions/registerFormat";

export function Figure({ cents, className }: { cents: number; className?: string }) {
  const { whole, fraction } = splitMinorDigits(fmtCentsSigned(cents), currencyMinorDigits());
  return (
    <span data-slot="figure" className={cn("figure whitespace-nowrap", className)}>
      {whole}
      {fraction ? <span className="ml-[0.04em] align-[0.6em] text-[0.45em] tracking-normal text-muted-foreground">{fraction}</span> : null}
    </span>
  );
}
