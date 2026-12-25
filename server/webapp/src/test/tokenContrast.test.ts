/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

const tokens = readFileSync(new URL("../index.css", import.meta.url), "utf8");

type Rgb = readonly [number, number, number];

function themeBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tokens.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`));
  if (!match) throw new Error(`Missing token block ${selector}`);
  return match[1]!;
}

function oklch(block: string, name: string): Rgb {
  const alias = block.match(new RegExp(`--${name}:\\s*var\\(--([\\w-]+)\\)`));
  const aliasedToken = alias?.[1];
  if (aliasedToken) return oklch(block, aliasedToken);
  const match = block.match(
    new RegExp(`--${name}:\\s*oklch\\(([-.\\d]+)%?\\s+([-.\\d]+)\\s+([-.\\d]+)\\)`),
  );
  if (!match) throw new Error(`Missing OKLCH token --${name}`);

  const lightness = Number(match[1]) / (match[0].includes(`${match[1]}%`) ? 100 : 1);
  const chroma = Number(match[2]);
  const hue = (Number(match[3]) * Math.PI) / 180;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);

  const lRoot = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = lightness - 0.0894841775 * a - 1.291485548 * b;
  const l = lRoot ** 3;
  const m = mRoot ** 3;
  const s = sRoot ** 3;

  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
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

function expectContrast(block: string, foreground: string, background: string, minimum = 4.5) {
  expect(
    contrast(oklch(block, foreground), oklch(block, background)),
    `${foreground} on ${background}`,
  ).toBeGreaterThanOrEqual(minimum);
}

describe("principal UI token contrast", () => {
  const light = themeBlock(":root");
  const dark = themeBlock('[data-theme="dark"]');

  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme meets WCAG AA for text and semantic states", (_theme, block) => {
    expectContrast(block, "foreground", "card", 7);
    expectContrast(block, "muted-foreground", "card");
    expectContrast(block, "primary-foreground", "primary");
    expectContrast(block, "positive", "card");
    expectContrast(block, "destructive", "card");
    // --warning is a label colour and a bar/tint; --warning-foreground sits on a solid fill.
    expectContrast(block, "warning", "card");
    expectContrast(block, "warning-foreground", "warning");
    expectContrast(block, "positive-foreground", "positive");
  });

  // The page ground is a distinct surface, so card pairings are asserted on it too.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme holds the same bar on the page ground", (_theme, block) => {
    expectContrast(block, "foreground", "background", 7);
    expectContrast(block, "muted-foreground", "background");
    expectContrast(block, "primary", "background");
    expectContrast(block, "positive", "background");
    expectContrast(block, "destructive", "background");
  });

  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme keeps accent text readable where it is used", (_theme, block) => {
    expectContrast(block, "primary", "card");
    expectContrast(block, "sidebar-accent-foreground", "sidebar-accent", 7);
    expectContrast(block, "sidebar-foreground", "sidebar", 7);
    expectContrast(block, "sidebar-primary", "sidebar-accent");
    expectContrast(block, "sidebar-primary-foreground", "sidebar-primary");
    expectContrast(block, "sidebar-primary", "sidebar");
  });

  // Small muted text sits on raised surfaces too (hover rows, group bands, chips).
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme keeps muted text readable on raised surfaces", (_theme, block) => {
    expectContrast(block, "muted-foreground", "muted");
    expectContrast(block, "accent-foreground", "accent", 7);
    expectContrast(block, "secondary-foreground", "secondary", 7);
    expectContrast(block, "popover-foreground", "popover", 7);
  });

  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme negative amounts clear AA on both rail surfaces", (_theme, block) => {
    expectContrast(block, "sidebar-negative", "sidebar");
    expectContrast(block, "sidebar-negative", "sidebar-accent");
  });

  // Spending bars: under, met and over are 5px marks on the muted track and the card, and must not read as each other.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme keeps the three spending bar states visible and apart", (_theme, block) => {
    for (const state of ["positive", "met", "destructive"]) {
      expectContrast(block, state, "card", 3);
      expectContrast(block, state, "muted", 3);
    }
    expect(oklabDistance(oklabOf(block, "met"), oklabOf(block, "transfer")), "met vs transfer").toBeGreaterThanOrEqual(0.04);
    expect(oklabDistance(oklabOf(block, "met"), oklabOf(block, "positive")), "met vs positive").toBeGreaterThanOrEqual(0.1);
    expect(oklabDistance(oklabOf(block, "met"), oklabOf(block, "destructive")), "met vs destructive").toBeGreaterThanOrEqual(0.1);
  });

  // The rail must be separable from the ground or the spine disappears.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme keeps the rail distinguishable from the page ground", (_theme, block) => {
    const rail = contrast(oklch(block, "sidebar"), oklch(block, "background"));
    expect(rail, "rail against the page ground").toBeGreaterThan(1.02);
    const active = contrast(oklch(block, "sidebar-accent"), oklch(block, "sidebar"));
    expect(active, "active wash against the rail").toBeGreaterThan(1.05);
  });

  // WCAG 1.4.11: control boundaries and the focus ring need 3:1 on every surface; decorative --border is exempt.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme control boundaries and focus rings clear 3:1 on every surface", (_theme, block) => {
    for (const surface of ["card", "background", "popover"]) {
      expectContrast(block, "control-border", surface, 3);
      expectContrast(block, "ring", surface, 3);
    }
    expect(themeBlock("@utility focus-ring")).toContain("outline-color: var(--ring)");
    expectContrast(themeBlock(".bg-panel") + block, "ring", "panel", 3);
    expectContrast(block, "sidebar-ring", "sidebar", 3);
    expectContrast(block, "sidebar-ring", "sidebar-accent", 3);
  });

  // The flow ribbon is a 4px bar held to 3:1 non-text contrast; green and red are asserted as ink above.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme keeps the transfer ribbon visible on a register row", (_theme, block) => {
    expectContrast(block, "transfer", "card", 3);
  });

  // Chart marks need 3:1; money tokens also colour key figures, so 4.5:1 as text and apart by hue for colour-blind readers.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme chart colours stay visible and the money pair stays apart", (_theme, block) => {
    for (const token of ["chart-other", "money-in", "money-out", ...Array.from({ length: 8 }, (_, index) => `cat-${index + 1}`)]) {
      expectContrast(block, token, "card", 3);
      expectContrast(block, token, "background", 3);
    }
    for (const token of ["money-in", "money-out"]) {
      expectContrast(block, token, "card");
      expectContrast(block, token, "background");
      expectContrast(block, token, "popover");
    }
    // 0.15 is the dataviz normal-vision floor (OKLab Delta E 15).
    expect(oklabDistance(oklabOf(block, "money-in"), oklabOf(block, "money-out")), "money-in vs money-out").toBeGreaterThanOrEqual(0.15);
    // Plan bars and the burn-down put "behind" next to "overspent", so they must not read as one colour.
    expect(oklabDistance(oklabOf(block, "warning"), oklabOf(block, "money-out")), "warning vs money-out").toBeGreaterThanOrEqual(0.1);
  });

  // badgeVariants' exact weights, so a token or tint change fails here where a string match on Badge would not.
  const CHIP_TINT = 0.1;

  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme money chips clear AA for their own foreground", (_theme, block) => {
    for (const token of ["positive", "destructive", "warning"] as const) {
      const ink = oklch(block, token);
      const background = mix(ink, oklch(block, "card"), CHIP_TINT);
      expect(contrast(ink, background), `${token} chip`).toBeGreaterThanOrEqual(4.5);
    }
    // The money-in and money-out chips sit on the neutral wash, not their own hue.
    expectContrast(block, "money-in", "muted");
    expectContrast(block, "money-out", "muted");
  });

  // A status pill fill must read as a shape on a card, and the three states must not look alike.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s theme status fills carry AA ink and stay apart", (_theme, block) => {
    const fills = ["money-in-soft", "warning-soft", "money-out-soft"] as const;
    for (const fill of fills) {
      expectContrast(block, "foreground", fill, 7);
      expectContrast(block, "muted-foreground", fill);
      expect(contrast(oklch(block, fill), oklch(block, "card")), `${fill} against a card`).toBeGreaterThan(1.12);
    }
    for (const [first, second] of [[fills[0], fills[1]], [fills[1], fills[2]], [fills[0], fills[2]]] as const) {
      expect(oklabDistance(oklabOf(block, first), oklabOf(block, second)), `${first} vs ${second}`).toBeGreaterThanOrEqual(0.06);
    }
  });

  // Mid-lightness hues cannot clear AA on their own wash, so the glyph uses foreground ink on a 15% wash.
  test.each([
    ["light", light],
    ["dark", dark],
  ] as const)("%s categorical icons clear AA on a 15% tint over cards", (_theme, block) => {
    for (let index = 1; index <= 8; index++) {
      const color = oklch(block, `cat-${index}`);
      const tintedCard = mix(color, oklch(block, "card"), 0.15);
      expect(contrast(oklch(block, "foreground"), tintedCard), `cat-${index} icon`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
