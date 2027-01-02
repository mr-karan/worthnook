// Draws the words and shapes around the recordings, with the brand's fonts and colors.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

export const ivory = "#FFF8EC", ink = "#17211E", quiet = "#52605B", panel = "#06544B", pale = "#CBE8E8";

const escape = (words: string) => words.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
export const lines = (words: string[], x: number, y: number, size: number, color: string, family = "Bricolage Grotesque", anchor = "start") =>
  words.map((line, i) => `<text x="${x}" y="${y + i * size * (family === "Figtree" ? 1.4 : 1.08)}" font-family="${family}" font-size="${size}" ` +
    `letter-spacing="${family === "Figtree" ? 0 : size * -0.012}" fill="${color}" text-anchor="${anchor}">${escape(line)}</text>`).join("");

const root = resolve(import.meta.dir, "../..");

/**
 * Cuts plain fonts into [folder]/fonts, because Pango reads plain fonts only, and returns what rsvg-convert needs to find them.
 * The film also asks for a bold text face and a monospaced one.
 */
export async function faces(folder: string, film = false) {
  const fonts = join(folder, "fonts"), source = join(root, "mobile/assets/fonts");
  mkdirSync(fonts, { recursive: true });
  mkdirSync(join(folder, "cache"), { recursive: true });
  const cut = (from: string, axes: string[], to: string) => $`fonttools varLib.instancer ${from} ${axes} -q -o ${fonts}/${to}.ttf`.quiet();
  await Promise.all([
    cut(`${source}/Bricolage.ttf`, ["wght=800", "wdth=100", "opsz=72"], "title"),
    cut(`${source}/Figtree.ttf`, ["wght=500"], "text"),
    ...film ? [
      cut(`${source}/Figtree.ttf`, ["wght=700"], "bold"),
      // The site has Geist Mono only as WOFF2, which fonttools can't open here.
      $`cp ${root}/website/site/assets/fonts/geist-mono-latin-wght-normal.woff2 ${folder}/mono.woff2 && woff2_decompress ${folder}/mono.woff2`.quiet()
        .then(() => cut(`${folder}/mono.ttf`, ["wght=500"], "mono")),
    ] : [],
  ]);
  await Bun.write(join(folder, "fonts.conf"), `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fonts}</dir><cachedir>${folder}/cache</cachedir></fontconfig>`);
  return { ...process.env, FONTCONFIG_FILE: join(folder, "fonts.conf"), PANGOCAIRO_BACKEND: "fontconfig" };
}

/** Returns a function that turns SVG into a PNG in [folder]. */
export async function brush(folder: string, width: number, height: number) {
  const env = await faces(folder);
  return async (name: string, body: string) => {
    const svg = join(folder, name + ".svg"), png = join(folder, name + ".png");
    await Bun.write(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`);
    await $`rsvg-convert ${svg} -o ${png}`.env(env);
    return png;
  };
}
