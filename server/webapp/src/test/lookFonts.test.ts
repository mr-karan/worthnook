import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const looks = new URL("../../public/looks/", import.meta.url);

test("a theme's font has its content hash in its name, because browsers never ask for it again", () => {
  const fonts = readdirSync(new URL("fonts/", looks)).filter((name) => name.endsWith(".woff2"));
  for (const name of fonts) {
    const hash = createHash("sha256").update(readFileSync(new URL("fonts/" + name, looks))).digest("hex").slice(0, 8);
    expect(name.split(".").at(-2), name).toBe(hash);
  }
  const used = readdirSync(looks).filter((name) => name.endsWith(".css"))
    .flatMap((name) => [...readFileSync(new URL(name, looks), "utf8").matchAll(/url\("fonts\/([^"]+)"\)/g)].map((match) => match[1]));
  expect(used.sort()).toEqual(fonts.sort());
});
