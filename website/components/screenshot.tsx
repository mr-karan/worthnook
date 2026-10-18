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
  const common = { width, height, loading: 'lazy' as const, decoding: 'async' as const };
  return (
    <span className="wn-shot">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="wn-shot-light" src={`${src}.webp`} alt={alt} {...common} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="wn-shot-dark" src={`${src}-dark.webp`} alt="" aria-hidden="true" {...common} />
    </span>
  );
}
