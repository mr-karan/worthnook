'use client';

import { useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import './look.css';

export type Theme = 'light' | 'dark';

function readTheme(root: HTMLElement): Theme {
  if (root.classList.contains('dark')) return 'dark';
  if (root.classList.contains('light')) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** The site's theme: next-themes sets `dark` or `light` on <html> before paint, so read it before this paints too. */
export function useSiteTheme(): Theme {
  const [theme, setTheme] = useState<Theme>('light');
  useLayoutEffect(() => {
    const root = document.documentElement;
    const read = () => setTheme(readTheme(root));
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/**
 * A scene on the page: a placeholder box until hydration (the stage picks wide
 * or compact from its measured width), then the stage, and a Replay button
 * that remounts it.
 */
export function SceneHost({ width, height, className, children }: {
  width: number;
  height: number;
  /** Names the placeholder for the scene's own compact height rule. */
  className: string;
  children: (theme: Theme) => ReactNode;
}) {
  const theme = useSiteTheme();
  const [run, setRun] = useState(0);
  const [mounted, setMounted] = useState(false);
  useLayoutEffect(() => setMounted(true), []);
  const box = { '--wn-w': width, '--wn-h': height } as CSSProperties;
  return (
    <div className={`wn-host ${className}`} style={box}>
      {mounted ? <div key={run}>{children(theme)}</div> : <div className="wn-placeholder" />}
      <button type="button" className="wn-replay" onClick={() => setRun((n) => n + 1)}>
        <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
        Replay
      </button>
    </div>
  );
}
