type ScreenshotProps = {
  /** File name under /docs/assets/, without the `-dark` suffix or extension, such as `landing/web-plan-focus`. */
  name: string;
  alt: string;
  width?: number;
  /** Intrinsic height, to keep layout stable. */
  height?: number;
};

/** One screenshot in its light and dark variants; CSS shows the one that matches the theme. */
export function Screenshot({ name, alt, width = 720, height }: ScreenshotProps) {
  const src = `/docs/assets/${name}`;
  // Width is the CSS size of the capture, so text shows at real size. Wide shots scroll on a phone instead of shrinking.
  const wide = width >= 500;
  const style = { maxWidth: `min(100%, ${width}px)`, minWidth: wide ? '34rem' : undefined };
  const common = { width, height, style, loading: 'lazy' as const, decoding: 'async' as const };
  return (
    <span className="wn-shot">
      <span className="wn-scroll">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="wn-shot-light" src={`${src}.webp`} alt={alt} {...common} />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="wn-shot-dark" src={`${src}-dark.webp`} alt="" aria-hidden="true" {...common} />
      </span>
      {wide ? <span className="wn-scroll-hint" aria-hidden="true">Scroll sideways to see all of it.</span> : null}
    </span>
  );
}
