// Cuts the launch video from recordings of the real apps. See README.md.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { brush, ink, ivory, lines, pale, panel, quiet } from "./draw.ts";

const [list, phoneDir, out, only] = process.argv.slice(2);
if (!list || !phoneDir || !out) throw new Error("Use: make.ts <scenes.json> <folder of phone clips> <video to write> [scene]");
const root = resolve(import.meta.dir, "../..");
const media = join(root, "website/site/media");
const W = 1920, H = 1080, FPS = 30, FADE = 0.4;

type Scene = {
  name: string;
  seconds: number;
  title: string[];
  sub: string[];
  /** The recording: a .mov from the phone app, or an .mp4 from the site. Then where to start in it, a still stretch to leave out, and how long to hold its first frame. */
  clip?: { file: string; from?: number; to?: number; skip?: [number, number]; hold?: number; speed?: number; kind: "phone" | "window" };
  /** What the person says, in the scene about an agent. */
  says?: string;
};
const scenes: Scene[] = JSON.parse(await Bun.file(join(import.meta.dir, list)).text());

const tmp = mkdtempSync(join(tmpdir(), "worthnook-launch-"));
try {
  const draw = await brush(tmp, W, H);
  const mark = (await Bun.file(join(root, "brand/worthnook-mark-inverse.svg")).text()).match(/<g[\s\S]*<\/g>/)![0];
  const valley = (await Bun.file(join(root, "server/webapp/src/assets/valley.svg")).text()).replace("<svg ", `<svg x="-480" y="461" width="2400" height="619.4" `);

  async function card(scene: Scene) {
    const ground = await draw(scene.name + "-ground", `<rect width="${W}" height="${H}" fill="${panel}"/>${valley}
      <defs><linearGradient id="fade" x2="0" y2="1"><stop stop-color="${panel}"/><stop offset="1" stop-color="${panel}" stop-opacity="0"/></linearGradient></defs>
      <rect y="460" width="${W}" height="330" fill="url(#fade)"/>`);
    const first = scene.name === "open";
    const title = await draw(scene.name + "-title", first
      ? `<svg x="650" y="176" width="150" height="150" viewBox="0 0 1024 1024">${mark}</svg>${lines(["Worthnook"], 810, 286, 104, ivory)}`
      : lines(scene.title, W / 2, 240, 104, ivory, undefined, "middle"));
    const sub = await draw(scene.name + "-sub", lines(scene.sub, W / 2, first ? 410 : 372, first ? 46 : 42, pale, "Figtree", "middle"));
    return { inputs: ["-loop", "1", "-i", ground], graph: "[0]null[base]", next: 1, title, sub };
  }

  async function product(scene: Scene) {
    const { file, from = 0, to = 999, skip = [0, 0], hold = 0, speed = 1, kind } = scene.clip!;
    const phone = kind === "phone";
    // The site's phone clips have no status bar, so a real phone's corners would cut their header.
    const box = phone ? { x: 1170, y: 84, w: 540, h: 1174, r: file.endsWith(".mov") ? 80 : 40, edge: 13 } : { x: 668, y: 180, w: 1200, h: 938, r: 24, edge: 0 };
    const rect = (grow: number, rest: string) =>
      `<rect x="${box.x - grow}" y="${box.y - grow}" width="${box.w + grow * 2}" height="${box.h + grow * 2}" rx="${box.r + grow}" ${rest}/>`;
    const ground = await draw(scene.name + "-ground", `<rect width="${W}" height="${H}" fill="${ivory}"/>`);
    const back = await draw(scene.name + "-back", `<defs><filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="34"/></filter></defs>
      <g transform="translate(0 26)" opacity="0.2" filter="url(#soft)">${rect(box.edge, `fill="${ink}"`)}</g>${rect(phone ? box.edge : 1.5, `fill="${phone ? ink : "#D9DDD3"}"`)}`);
    const mask = await draw(scene.name + "-mask", `<rect width="${W}" height="${H}" fill="black"/>${rect(0, 'fill="white"')}`);
    const top = scene.says ? 300 : 540 - (scene.title.length * 98 + scene.sub.length * 50 + 24) / 2 + 78;
    const title = await draw(scene.name + "-title", lines(scene.title, 130, top, 90, ink));
    const below = top + scene.title.length * 97 + 4;
    const sub = await draw(scene.name + "-sub", lines(scene.sub, 132, below, 36, quiet, "Figtree") + (scene.says
      ? `<rect x="130" y="${below - 20}" width="404" height="92" rx="30" fill="${panel}"/>${lines([scene.says], 168, below + 38, 36, ivory, "Figtree")}` : ""));
    const clip = join(file.endsWith(".mov") ? resolve(phoneDir!) : media, file);
    const trim = `fps=60,select='between(t,${from},${to})*(lt(t,${skip[0]})+gte(t,${skip[1]}))',setpts=N/60/${speed}/TB,fps=${FPS}`;
    return {
      inputs: ["-loop", "1", "-i", ground, "-loop", "1", "-i", back, "-i", clip, "-loop", "1", "-i", mask],
      // The product is one layer, so its frame, shadow and screen arrive together.
      graph: `[2]${trim},tpad=start_mode=clone:start_duration=${hold}:stop_mode=clone:stop_duration=60,scale=${box.w}:${box.h}:flags=lanczos,format=rgba,` +
        `pad=${Math.max(W, box.x + box.w)}:${Math.max(H, box.y + box.h)}:${box.x}:${box.y},crop=${W}:${H}:0:0[screen];` +
        `[3]format=gray[mask];[screen][mask]alphamerge[cut];[1][cut]overlay,format=rgba,fade=in:st=0.1:d=0.45:alpha=1[thing];` +
        `[0][thing]overlay=x=0:y='56*pow(1-min(t/0.9\\,1)\\,3)'[base]`,
      next: 4, title, sub,
    };
  }

  const wanted = scenes.filter(scene => !only || scene.name === only);
  const files = await Promise.all(wanted.map(async scene => {
    const made = scene.clip ? await product(scene) : await card(scene);
    const file = join(tmp, scene.name + ".mp4");
    const rise = (start: number) => `x=0:y='28*pow(1-min(max(t-${start}\\,0)/0.7\\,1)\\,3)'`;
    const graph = `${made.graph};[${made.next}]format=rgba,fade=in:st=0.25:d=0.5:alpha=1[title];[${made.next + 1}]format=rgba,fade=in:st=0.6:d=0.5:alpha=1[sub];` +
      `[base][title]overlay=${rise(0.25)}[b];[b][sub]overlay=${rise(0.6)},format=yuv420p[v]`;
    await $`ffmpeg -v error -y ${made.inputs} -loop 1 -i ${made.title} -loop 1 -i ${made.sub} -filter_complex ${graph} -map [v] -t ${scene.seconds} -r ${FPS} -c:v libx264 -crf 12 -preset veryfast ${file}`;
    return file;
  }));

  let graph = "", last = "0", at = 0;
  for (const [i, scene] of wanted.entries()) {
    if (i) {
      graph += `[${last}][${i}]xfade=duration=${FADE}:offset=${(at - FADE).toFixed(3)}[x${i}];`;
      last = "x" + i;
      at -= FADE;
    }
    at += scene.seconds;
  }
  graph += `[${last}]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709[v]`;
  await $`ffmpeg -v error -y ${files.flatMap(file => ["-i", file])} -filter_complex ${graph} -map [v] -c:v libx264 -crf 17 -preset slow -an -movflags +faststart ${out}`;
  console.log(out, at.toFixed(1) + " seconds");
} finally {
  rmSync(tmp, { recursive: true });
}
