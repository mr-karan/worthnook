import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { expect, test } from "vitest";

const sourceRoot = resolve(import.meta.dirname, "..");

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? tsxFiles(path) : entry.name.endsWith(".tsx") ? [path] : [];
  });
}

test("JSX uses theme tokens instead of literal colours across src", () => {
  const violations = tsxFiles(sourceRoot).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    const raw = /#[\da-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\s*\(/g;
    // `[stroke='#ccc']` selects a Recharts default so it can be replaced with
    // a token; it matches a literal, it does not paint one.
    return [...source.matchAll(raw)].filter((match) => !source.slice(0, match.index).endsWith("='")).map((match) =>
      `${relative(sourceRoot, path)}:${source.slice(0, match.index).split("\n").length}: ${match[0]}`,
    );
  });
  expect(violations).toEqual([]);
});
