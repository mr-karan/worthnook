import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// On slow 3G the bundle took about 20 s; until then the page had no words at all.
test("the page shell says it is loading before any script runs", () => {
  const html = readFileSync("index.html", "utf8");
  const root = /<div id="root">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  expect(root).toContain("Loading Worthnook…");
});
