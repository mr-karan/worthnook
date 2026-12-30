/// <reference types="node" />
import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { LOOKS } from "@/lib/look";

const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const shared = file("../index.css");
const sheet = (look: string) => file(look === "original" ? "../original.css" : `../../public/looks/${look}.css`);

type Rgb = readonly [number, number, number];

function themeBlock(tokens: string, selector: string): string {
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
  ...on(["muted"], 4.5, ["muted-foreground", "money-in", "money-out"]),
  ...on(["accent"], 7, ["accent-foreground"]),
  ...on(["money-in-soft"], 4.5, ["funded"]),
  ...on(["panel"], 7, ["panel-foreground"]),
  ...on(["panel"], 4.5, ["panel-muted"]),
  ...on(["secondary"], 7, ["secondary-foreground"]),
  ...on(["popover"], 7, ["popover-foreground"]),
  ...on(["sidebar", "sidebar-accent"], 7, ["sidebar-foreground"]),
  ...on(["sidebar", "sidebar-accent"], 4.5, ["sidebar-primary", "sidebar-negative"]),
  ...on(["sidebar-primary"], 4.5, ["sidebar-primary-foreground"]),
  ...on(["money-in-soft", "warning-soft", "money-out-soft"], 7, ["foreground"]),
  ...on(["money-in-soft", "warning-soft", "money-out-soft"], 4.5, ["muted-foreground"]),
  ...on(["card", "muted"], 3, ["positive", "met", "destructive"]),
  ...on(["card"], 3, ["transfer"]),
  ...on(["card", "background", "popover"], 3, ["control-border", "ring"]),
  ...on(["sidebar", "sidebar-accent"], 3, ["sidebar-ring"]),
  // The bar beside the row a key is on, in a menu or list.
  ...on(["accent"], 3, ["ring"]),
  // Surfaces only have to be told apart.
  ...on(["card"], 1.12, ["money-in-soft", "warning-soft", "money-out-soft"]),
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

const names = (block: string) => [...block.matchAll(/^    --([\w-]+):/gm)].map((match) => match[1]!);

test.each(LOOKS.flatMap((look) => ["light", "dark"].map((shade) => [look, shade] as const)))("%s, %s: text, marks and surfaces are readable and apart", (look, shade) => {
  const light = themeBlock(sheet(look), `[data-look="${look}"]`);
  // The dark block comes first, because it wins over the light one.
  const block = shade === "dark" ? themeBlock(sheet(look), `[data-look="${look}"][data-theme="dark"]`) + light : light;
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
  // The rail stands apart by its colour, or by a line that can be seen.
  const rail = oklch(block, "sidebar");
  expect.soft(contrast(rail, oklch(block, "background")) >= 1.02 || contrast(oklch(block, "sidebar-border"), rail) >= 3, "rail edge").toBe(true);
  const panel = themeBlock(shared, ".bg-panel, .lead") + block;
  expect.soft(contrast(oklch(panel, "ring"), oklch(panel, "panel")), "ring on panel").toBeGreaterThanOrEqual(3);
});

test("the row a key is on has a bar in the ring colour, and stays visible in a contrast theme", () => {
  const marked = ':is([role="menuitem"], [role="option"]):is([data-highlighted], [data-selected="true"])';
  expect(shared.split(`${marked} {`)[1]).toMatch(/^[^}]*&::before \{[^}]*background: var\(--ring\)/);
  const forced = shared.split("@media (forced-colors: active) {")[1]!.split("\n}")[0]!;
  expect(forced).toMatch(/\[aria-current\][^{]*\[aria-pressed="true"\][^{]*\{[^}]*background: Highlight;\s*color: HighlightText;/);
  expect(forced).toContain(`${marked}::before`);
  expect(forced).toMatch(/svg \{ color: ButtonText; \}/);
});

test.each(LOOKS)("%s asks the browser for controls that match its shade", (look) => {
  const css = look === "original" ? shared : sheet(look);
  expect(css).toMatch(/color-scheme: light;/);
  expect(css).toMatch(/\[data-theme="dark"\] \{\s*color-scheme: dark;/);
});

test("the focus ring uses the ring colour", () => {
  expect(themeBlock(shared, "@utility focus-ring")).toContain("outline-color: var(--ring)");
});

test.each(LOOKS)("%s sets every token, so nothing is left over from another look", (look) => {
  const original = sheet("original");
  const set = new Set(names(themeBlock(sheet(look), `[data-look="${look}"]`)));
  expect(names(themeBlock(original, '[data-look="original"]')).filter((name) => !set.has(name))).toEqual([]);
  const dark = new Set(names(themeBlock(sheet(look), `[data-look="${look}"][data-theme="dark"]`)));
  expect(names(themeBlock(original, '[data-look="original"][data-theme="dark"]')).filter((name) => !dark.has(name))).toEqual([]);
});

test.each(LOOKS)("%s keeps a touch target at 44 pixels or more", (look) => {
  const [, rem] = themeBlock(sheet(look), `[data-look="${look}"]`).match(/--touch: ([\d.]+)rem;/)!;
  expect(Number(rem) * 16).toBeGreaterThanOrEqual(44);
});

test.each(LOOKS)("%s colours the browser bar like the page", (look) => {
  const light = themeBlock(sheet(look), `[data-look="${look}"]`);
  const dark = themeBlock(sheet(look), `[data-look="${look}"][data-theme="dark"]`);
  for (const block of [light, dark]) {
    const hex = block.match(/--browser-bar: #([0-9a-f]{6});/)![1]!;
    const bar = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
    const page = oklch(block, "background").map((part) => part <= 0.0031308 ? 12.92 * part : 1.055 * part ** (1 / 2.4) - 0.055);
    for (const part of [0, 1, 2]) expect(Math.abs(bar[part]! - page[part]!)).toBeLessThan(0.02);
  }
});

test("Plain's reversed group rows keep every ink readable", () => {
  const plain = sheet("plain");
  for (const [tokens, row] of [['[data-look="plain"]', '& [data-slot="plan-group"]'], ['[data-look="plain"][data-theme="dark"]', '&[data-theme="dark"] [data-slot="plan-group"]']] as const) {
    const inks = plain.slice(plain.indexOf(row + " {\n")).split("}")[0]!;
    const band = oklch(themeBlock(plain, tokens), "foreground");
    for (const [ink, minimum] of [["money-in", 4.5], ["money-out", 4.5], ["muted-foreground", 4.5], ["ring", 3]] as const) {
      expect.soft(contrast(oklch(inks, ink), band), `${ink} in ${tokens}`).toBeGreaterThanOrEqual(minimum);
    }
  }
});
