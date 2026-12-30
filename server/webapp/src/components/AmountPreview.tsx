import { amountPreview, type MajorUnitParseOptions } from "@/lib/money";
import { cn } from "cn";

/** Shows what a typed sum or decimal comma comes to, under the field it was typed in. */
export function AmountPreview({ value, className, ...options }: MajorUnitParseOptions & { value: string; className?: string }) {
  const text = amountPreview(value, options);
  return text && <span aria-live="polite" className={cn("text-sm text-muted-foreground tabular-nums", className)}>{text}</span>;
}
