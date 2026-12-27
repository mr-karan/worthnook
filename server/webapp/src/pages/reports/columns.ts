import { currencyMinorDigits } from "@/lib/money";

/** How many times the next one a column must be before it is cut. Below this the others are still readable. */
const FLATTENS = 5;

/**
 * Sizes a column chart so a few huge values do not flatten the rest. Heights stay in proportion up to `limit`;
 * a value past it is cut, and the chart must say so. At most a quarter of the columns are cut, and two always stay whole.
 */
export function columnScale(values: number[]): { limit: number; ticks: number[] } {
  const sizes = values.map(Math.abs).filter(Boolean).sort((a, b) => b - a);
  let limit = sizes[0] ?? 1, widest = FLATTENS;
  for (let cut = 1; cut <= Math.max(1, sizes.length / 4) && cut <= sizes.length - 2; cut++) {
    const gap = sizes[cut - 1]! / sizes[cut]!;
    if (gap > widest) { widest = gap; limit = sizes[cut]!; }
  }
  const unit = 10 ** currencyMinorDigits();
  const rough = limit / unit / 3, power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, ([1, 2, 5].find((n) => n * power >= rough) ?? 10) * power) * unit;
  return { limit, ticks: Array.from({ length: Math.floor(limit / step) }, (_, i) => (i + 1) * step) };
}
