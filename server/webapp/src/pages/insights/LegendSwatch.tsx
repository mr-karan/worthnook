/** The wrapping span stops the chart legend resizing the svg to a square icon. */
export function LineSwatch({ colour, dash }: { colour: string; dash?: string }) {
  return (
    <span aria-hidden="true" className="inline-flex shrink-0">
      <svg width={16} height={8} viewBox="0 0 16 8">
        <line x1={1} y1={4} x2={15} y2={4} stroke={colour} strokeWidth={2.5} strokeDasharray={dash} strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function DotSwatch({ colour }: { colour: string }) {
  return <span aria-hidden="true" className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: colour }} />;
}
