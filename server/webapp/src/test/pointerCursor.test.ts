/// <reference types="node" />
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

// Tailwind utilities come last, so `cursor-default` would beat the base layer's pointer cursor.
const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
const uiDir = fileURLToPath(new URL("../components/ui", import.meta.url));

describe("clickable things say so", () => {
  test("the stylesheet gives every clickable element a pointer cursor", () => {
    const rule = css.slice(css.indexOf("@layer base"), css.indexOf("@layer components"));
    expect(rule).toContain("cursor: pointer");
    for (const clickable of [
      "button",
      '[role="button"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      "summary",
      "label[for]",
      "select",
    ]) {
      expect(rule, clickable).toContain(clickable);
    }
    expect(rule).toContain("cursor: not-allowed");
  });

  test("no primitive opts back out of the pointer cursor", () => {
    const offenders = readdirSync(uiDir)
      .filter((name) => name.endsWith(".tsx"))
      .filter((name) => readFileSync(`${uiDir}/${name}`, "utf8").includes("cursor-default"));
    expect(offenders).toEqual([]);
  });
});
