import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { expect, test } from "vitest";

import { categoryColours } from "@/lib/chartTheme";

const sourceRoot = resolve(import.meta.dirname, "..");

function chartFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return chartFiles(path);
    if (!entry.name.endsWith(".tsx") || entry.name.endsWith(".test.tsx")) return [];
    return readFileSync(path, "utf8").includes('from "recharts"') ? [path] : [];
  });
}

test("every chart takes its colours, dashes, radii and widths from chartTheme", () => {
  // `var(--color-<key>)` reads a ChartContainer config entry, which itself comes from the theme;
  // `--burn-down-row-height` is layout, not paint.
  const literal = /var\(--(?!color-|burn-down-)[\w-]+\)|strokeDasharray="|radius=\{\d|rx=\{\d|strokeWidth=\{[\d.]+\}/g;
  const violations = chartFiles(sourceRoot)
    .filter((path) => !path.endsWith(join("components", "ui", "chart.tsx")))
    .flatMap((path) => {
      const source = readFileSync(path, "utf8");
      return [...source.matchAll(literal)].map((match) =>
        `${relative(sourceRoot, path)}:${source.slice(0, match.index).split("\n").length}: ${match[0]}`);
    });
  expect(violations).toEqual([]);
});

test("a category keeps its colour across charts and neighbours never match", () => {
  const ids = ["groceries", "rent", "dining", "fuel", "travel", "kids", "health", "gifts"];
  const all = categoryColours(ids);
  expect(new Set(all).size).toBe(ids.length);
  // The largest category wins its own hue, so it matches in a chart that shows fewer series.
  expect(categoryColours(ids.slice(0, 1))[0]).toBe(all[0]);
  expect(categoryColours(ids)).toEqual(all);
});
