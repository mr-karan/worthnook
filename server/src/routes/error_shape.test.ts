import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";

const SOURCE = join(import.meta.dirname, "..");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

// No handler may answer { error } without a code.
test("no handler builds an error body by hand", () => {
  const offenders = sourceFiles(SOURCE).flatMap((file) => {
    if (file.endsWith("/errors.ts")) return [];
    const text = readFileSync(file, "utf8");
    return [...text.matchAll(/c\.json\(\s*\{\s*error\b[^}]*\}/g)]
      .filter((match) => !match[0].includes("error_description"))
      .map((match) => `${relative(SOURCE, file)}:${text.slice(0, match.index).split("\n").length}`);
  });
  expect(offenders).toEqual([]);
});
