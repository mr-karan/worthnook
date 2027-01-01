// Draws the words and shapes around the recordings, with the brand's fonts and colors.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

export const ivory = "#FFF8EC", ink = "#17211E", quiet = "#52605B", panel = "#06544B", pale = "#CBE8E8";

const escape = (words: string) => words.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
export const lines = (words: string[], x: number, y: number, size: number, color: string, family = "Bricolage Grotesque", anchor = "start") =>
  words.map((line, i) => `<text x="${x}" y="${y + i * size * (family === "Figtree" ? 1.4 : 1.08)}" font-family="${family}" font-size="${size}" ` +
    `letter-spacing="${family === "Figtree" ? 0 : size * -0.012}" fill="${color}" text-anchor="${anchor}">${escape(line)}</text>`).join("");

/** Returns a function that turns SVG into a PNG in [folder]. */
export async function brush(folder: string, width: number, height: number) {
  // Pango reads plain fonts only, so each weight is cut from the variable font first.
  const fonts = join(folder, "fonts"), source = resolve(import.meta.dir, "../../mobile/assets/fonts");
  mkdirSync(fonts);
  mkdirSync(join(folder, "cache"));
  await Promise.all([
    $`fonttools varLib.instancer ${source}/Bricolage.ttf wght=800 wdth=100 opsz=72 -q -o ${fonts}/title.ttf`.quiet(),
    $`fonttools varLib.instancer ${source}/Figtree.ttf wght=500 -q -o ${fonts}/text.ttf`.quiet(),
  ]);
  await Bun.write(join(folder, "fonts.conf"), `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fonts}</dir><cachedir>${folder}/cache</cachedir></fontconfig>`);
  return async (name: string, body: string) => {
    const svg = join(folder, name + ".svg"), png = join(folder, name + ".png");
    await Bun.write(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`);
    await $`rsvg-convert ${svg} -o ${png}`.env({ ...process.env, FONTCONFIG_FILE: join(folder, "fonts.conf"), PANGOCAIRO_BACKEND: "fontconfig" });
    return png;
  };
}
