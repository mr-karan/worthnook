/// <reference types="node" />
import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const tokens = readFileSync(new URL("../index.css", import.meta.url), "utf8");

type Rgb = readonly [number, number, number];

function themeBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tokens.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`));
  if (!match) throw new Error(`Missing token block ${selector}`);
  return match[1]!;
}

type Lab = readonly [number, number, number];

function oklabOf(block: string, name: string): Lab {
  const alias = block.match(new RegExp(`--${name}:\\s*var\\(--([\\w-]+)\\)`));
  if (alias?.[1]) return oklabOf(block, alias[1]);
  const match = block.match(new RegExp(`--${name}:\\s*oklch\\(([-.\\d]+)%\\s+([-.\\d]+)\\s+([-.\\d]+)\\)`));
  if (!match) throw new Error(`Missing OKLCH token --${name}`);
  const hue = (Number(match[3]) * Math.PI) / 180;
  return [Number(match[1]) / 100, Number(match[2]) * Math.cos(hue), Number(match[2]) * Math.sin(hue)];
}

function oklch(block: string, name: string): Rgb {
  const [lightness, a, b] = oklabOf(block, name);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function oklabDistance(first: Lab, second: Lab): number {
  return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]);
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function luminance([red, green, blue]: Rgb): number {
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(foreground: Rgb, background: Rgb): number {
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function mix(first: Rgb, second: Rgb, weight: number): Rgb {
  return [0, 1, 2].map((i) => clamp(first[i]! * weight + second[i]! * (1 - weight))) as unknown as Rgb;
}

type Pair = readonly [ink: string, surface: string, minimum: number];
const on = (surfaces: string[], minimum: number, inks: string[]): Pair[] =>
  inks.flatMap((ink) => surfaces.map((surface) => [ink, surface, minimum] as const));

// WCAG: 4.5 for text, 7 for body text, 3 for bars, control edges and focus rings.
const PAIRS: Pair[] = [
  ...on(["card", "background"], 7, ["foreground"]),
  ...on(["card", "background"], 4.5, ["muted-foreground", "primary", "positive", "destructive"]),
  ...on(["card", "background", "popover"], 4.5, ["money-in", "money-out"]),
  ...on(["card"], 4.5, ["warning"]),
  ...on(["primary"], 4.5, ["primary-foreground"]),
  ...on(["positive"], 4.5, ["positive-foreground"]),
  ...on(["warning"], 4.5, ["warning-foreground"]),
  ...on(["muted"], 4.5, ["muted-foreground", "money-in", "money-out"]),
  ...on(["accent"], 7, ["accent-foreground"]),
  ...on(["secondary"], 7, ["secondary-foreground"]),
  ...on(["popover"], 7, ["popover-foreground"]),
  ...on(["sidebar"], 7, ["sidebar-foreground"]),
  ...on(["sidebar-accent"], 7, ["sidebar-accent-foreground"]),
  ...on(["sidebar", "sidebar-accent"], 4.5, ["sidebar-primary", "sidebar-negative"]),
  ...on(["sidebar-primary"], 4.5, ["sidebar-primary-foreground"]),
  ...on(["money-in-soft", "warning-soft", "money-out-soft"], 7, ["foreground"]),
  ...on(["money-in-soft", "warning-soft", "money-out-soft"], 4.5, ["muted-foreground"]),
  ...on(["card", "muted"], 3, ["positive", "met", "destructive"]),
  ...on(["card"], 3, ["transfer"]),
  ...on(["card", "background", "popover"], 3, ["control-border", "ring"]),
  ...on(["sidebar", "sidebar-accent"], 3, ["sidebar-ring"]),
  // Surfaces only have to be told apart.
  ...on(["card"], 1.12, ["money-in-soft", "warning-soft", "money-out-soft"]),
  ["sidebar", "background", 1.02],
  ["sidebar-accent", "sidebar", 1.05],
];

/** Colours shown side by side, with the least OKLab distance that keeps them from reading as one. */
const APART: Pair[] = [
  ["met", "transfer", 0.04],
  ["met", "positive", 0.1],
  ["met", "destructive", 0.1],
  ["money-in", "money-out", 0.15],
  ["warning", "money-out", 0.1],
  ["money-in-soft", "warning-soft", 0.06],
  ["warning-soft", "money-out-soft", 0.06],
  ["money-in-soft", "money-out-soft", 0.06],
];

// The weight badgeVariants tints a chip with its own ink.
const CHIP_TINT = 0.1;

test.each([
  ["light", ":root"],
  ["dark", '[data-theme="dark"]'],
])("%s theme keeps text, marks and surfaces readable and apart", (_theme, selector) => {
  const block = themeBlock(selector);
  for (const [ink, surface, minimum] of PAIRS) {
    expect.soft(contrast(oklch(block, ink), oklch(block, surface)), `${ink} on ${surface}`).toBeGreaterThanOrEqual(minimum);
  }
  for (const [first, second, minimum] of APART) {
    expect.soft(oklabDistance(oklabOf(block, first), oklabOf(block, second)), `${first} vs ${second}`).toBeGreaterThanOrEqual(minimum);
  }
  for (const token of ["positive", "destructive", "warning"]) {
    const ink = oklch(block, token);
    expect.soft(contrast(ink, mix(ink, oklch(block, "card"), CHIP_TINT)), `${token} chip`).toBeGreaterThanOrEqual(4.5);
  }
  expect(themeBlock("@utility focus-ring")).toContain("outline-color: var(--ring)");
  expect.soft(contrast(oklch(themeBlock(".bg-panel") + block, "ring"), oklch(themeBlock(".bg-panel") + block, "panel")), "ring on panel").toBeGreaterThanOrEqual(3);
});
