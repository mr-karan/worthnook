// Frames the phone app's own pictures for a store page, at the size Apple asks for a 6.9-inch iPhone.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { brush, ink, ivory, lines, panel } from "./draw.ts";

const [phoneDir, out] = process.argv.slice(2).map(path => resolve(path));
if (!phoneDir || !out) throw new Error("Use: store.ts <folder of phone pictures> <folder to write>");
const W = 1320, H = 2868;
const pages = [
  { shot: "overview", title: ["Always know", "what’s left."], dark: true },
  { shot: "log", title: ["Log a purchase", "in seconds."] },
  { shot: "what-if", title: ["Check before", "you buy."] },
  { shot: "plan", title: ["Give every", "rupee a job."] },
  { shot: "bills", title: ["See which bills", "are left."] },
  { shot: "activity", title: ["Find any", "purchase."] },
];

mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "worthnook-store-"));
try {
  const draw = await brush(tmp, W, H);
  const box = { x: 130, y: 590, w: 1060, h: 2305, r: 158 };
  const rect = (grow: number, rest: string) =>
    `<rect x="${box.x - grow}" y="${box.y - grow}" width="${box.w + grow * 2}" height="${box.h + grow * 2}" rx="${box.r + grow}" ${rest}/>`;
  const mask = await draw("mask", `<rect width="${W}" height="${H}" fill="black"/>${rect(0, 'fill="white"')}`);
  const island = await draw("island", `<rect x="${W / 2 - 166}" y="${box.y + 37}" width="332" height="97" rx="48.5" fill="#000"/>`);
  await Promise.all(pages.map(async ({ shot, title, dark }, i) => {
    const back = await draw(shot, `<rect width="${W}" height="${H}" fill="${dark ? panel : ivory}"/>` +
      `${lines(title, W / 2, 240, 138, dark ? ivory : ink, undefined, "middle")}${rect(24, `fill="${ink}"`)}`);
    await $`ffmpeg -v error -y -i ${back} -i ${join(phoneDir, shot + ".png")} -i ${mask} -i ${island} -filter_complex ${
      `[1]scale=${box.w}:${box.h}:flags=lanczos,format=rgba,pad=${W}:${box.y + box.h}:${box.x}:${box.y},crop=${W}:${H}:0:0[screen];` +
      "[2]format=gray[mask];[screen][mask]alphamerge[cut];[0][cut]overlay[a];[a][3]overlay,format=rgb24"} -frames:v 1 ${join(out, `${i + 1}-${shot}.png`)}`;
  }));
  console.log("Pictures are in", out);
} finally {
  rmSync(tmp, { recursive: true });
}
