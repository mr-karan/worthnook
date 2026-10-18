/** The one look every chart shares. Colour says what money did: money in,
 *  money out, budget health, or which category. A chart that needs another
 *  meaning adds it here, not in its own file. */
export const CHART_COLOUR = {
  in: "var(--money-in)",
  out: "var(--money-out)",
  /** Budget health, as on the Plan page bars: funded, behind, overspent. */
  onTrack: "var(--money-in)",
  behind: "var(--warning)",
  over: "var(--money-out)",
  /** Totals, averages and targets are drawn in ink. */
  ink: "var(--foreground)",
  /** Everything folded into "Other". */
  other: "var(--chart-other)",
  track: "var(--muted)",
  /** The zero line and other axis rules. */
  axis: "var(--border)",
} as const;

/** A past or comparison series keeps its hue and steps back. */
export function quiet(colour: string): string {
  return `color-mix(in oklab, ${colour} 45%, var(--muted))`;
}

export const BAR_RADIUS = 3;
export const BAR_UP: [number, number, number, number] = [BAR_RADIUS, BAR_RADIUS, 0, 0];
export const BAR_DOWN: [number, number, number, number] = [0, 0, BAR_RADIUS, BAR_RADIUS];

export const LINE_WIDTH = { primary: 2, secondary: 1.5 } as const;
/** Averages, targets and "usual" lines: always this dash. */
export const REFERENCE_DASH = "4 3";
export const DOT = { r: 3, stroke: "var(--card)", strokeWidth: 1.5 } as const;
export const HIGHLIGHT_DOT = { r: 4, stroke: "var(--card)", strokeWidth: 2 } as const;
/** A card-coloured underlay that lifts a line off the bars it crosses. */
export const LINE_HALO = { stroke: "var(--card)", strokeWidth: 5 } as const;
/** The card-coloured cut between stacked segments. */
export const SEGMENT_GAP = { stroke: "var(--card)", strokeWidth: 2 } as const;
export const AXIS_LABEL = { fill: "var(--muted-foreground)", fontSize: 12 } as const;
export const POINT_LABEL = { fill: "var(--foreground)", fontSize: 12 } as const;

const CATEGORY_HUES = 8;

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) {
    value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  }
  return value >>> 0;
}

/** Colours for categories (or groups) listed largest first. Each id starts at
 *  its own hue, so a category keeps its colour from chart to chart; a clash
 *  takes the next free hue, so neighbours in one chart never match. */
export function categoryColours(ids: ReadonlyArray<string>): string[] {
  const used = new Set<number>();
  return ids.map((id) => {
    let hue = hash(id) % CATEGORY_HUES;
    if (used.size < CATEGORY_HUES) {
      while (used.has(hue)) hue = (hue + 1) % CATEGORY_HUES;
    }
    used.add(hue);
    return `var(--cat-${hue + 1})`;
  });
}
