/** Neighbours in a stack sit two ramp steps apart; legend and tooltip name every
 * series, so a colour repeating after five is never the only signal. */
const SERIES_STEPS = [1, 3, 5, 2, 4] as const;

export function seriesColour(index: number): string {
  return `var(--chart-${SERIES_STEPS[index % SERIES_STEPS.length] ?? 1})`;
}
