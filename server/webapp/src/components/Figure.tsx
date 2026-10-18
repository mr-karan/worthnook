import { currencyMinorDigits, fmtCentsSigned } from "@/lib/money";
import { cn } from "@/lib/utils";
import { splitMinorDigits } from "@/pages/transactions/registerFormat";

/** A headline amount: large, light and tabular, with the minor digits set small
 *  and raised so the whole units read first. Every digit stays in the text, so
 *  a screen reader and a copy hear the exact amount. Negative amounts keep
 *  their minus sign; colour is the caller's and never the only signal. */
export function Figure({ cents, className }: { cents: number; className?: string }) {
  const { whole, fraction } = splitMinorDigits(fmtCentsSigned(cents), currencyMinorDigits());
  return (
    <span data-slot="figure" className={cn("figure whitespace-nowrap", className)}>
      {whole}
      {fraction ? <span className="ml-[0.04em] align-[0.6em] text-[0.45em] tracking-normal opacity-70">{fraction}</span> : null}
    </span>
  );
}
