// Cuts the launch film: draws every frame over recordings of the real app, then joins the frames and the sound. See README.md.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, join, resolve } from "node:path";
import { $ } from "bun";
import { faces } from "./draw.ts";
import { BEAT, FPS, H, W, type Picture, cover, filters, readFaces } from "./motion.ts";
import { type Film, scenes } from "./scenes.ts";
import { track } from "./sound.ts";

const [from, out, only] = process.argv.slice(2);
if (!from || !out) throw new Error("Use: make.ts <folder of launch clips> <video to write> [scene]");
if (only && !scenes.some(scene => scene.name === only)) throw new Error("Choose " + scenes.map(scene => scene.name).join(", "));
const clips = resolve(from), root = resolve(import.meta.dir, "../..");
// librsvg opens a picture only when it is beside the drawing or below it, so everything a frame shows is under this folder.
const work = join(clips, "work");
for (const folder of ["clips", "stills", "frames"]) mkdirSync(join(work, folder), { recursive: true });
const env = await faces(work, true);
readFaces(work);

/** A PNG's width and height, from its header. */
function sized(href: string): Picture {
  const head = readFileSync(join(work, href)).subarray(16, 24);
  return { href, size: { w: head.readUInt32BE(0), h: head.readUInt32BE(4) } };
}

// Every frame of every clip, as a picture. A clip is cut up again only when it was recorded again.
const recorded = readdirSync(clips).filter(file => file.endsWith(".mp4")).map(file => basename(file, ".mp4"));
await Promise.all(recorded.map(async name => {
  const folder = join(work, "clips", name), stamp = join(folder, "stamp"), taken = String(statSync(join(clips, name + ".mp4")).mtimeMs);
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === taken) return;
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  await $`ffmpeg -v error -y -i ${clips}/${name}.mp4 -vf scale=in_color_matrix=bt709:in_range=tv:out_range=pc:flags=accurate_rnd+full_chroma_int,format=rgb24 -start_number 0 ${folder}/%04d.png`;
  await Bun.write(stamp, taken);
}));
for (const picture of readdirSync(clips).filter(file => file.endsWith(".png"))) await $`cp ${clips}/${picture} ${work}/stills/${picture}`;
// The site already has these three pages at a phone's width.
for (const page of ["cash-flow", "household", "apps"]) await $`ffmpeg -v error -y -i ${root}/website/site/media/${page}-sm.webp ${work}/stills/${page}.png`;

const pictures = new Map<string, Picture>();
const picture = (href: string) => pictures.get(href) ?? pictures.set(href, sized(href)).get(href)!;
const film: Film = {
  clip(name, ...needs) {
    if (!recorded.includes(name)) throw new Error(`No ${name} clip in ${clips}. Record it with just film-launch ${name}`);
    const { seconds, marks, agent } = JSON.parse(readFileSync(join(clips, name + ".json"), "utf8")), last = Math.round(seconds * FPS) - 1;
    const missing = needs.find(mark => marks[mark] === undefined);
    if (missing) throw new Error(`The ${name} clip doesn't mark ${missing}. Record it again with just film-launch ${name}`);
    return { seconds, marks, agent, size: picture(`clips/${name}/0000.png`).size, frame: time => picture(`clips/${name}/${String(Math.min(last, Math.max(0, Math.round(time * FPS)))).padStart(4, "0")}.png`) };
  },
  still: name => picture(`stills/${name}.png`),
};

const starts = scenes.map((_, i) => scenes.slice(0, i).reduce((sum, scene) => sum + scene.beats * BEAT, 0));
const seconds = starts.at(-1)! + scenes.at(-1)!.beats * BEAT;
function frame(index: number) {
  const t = index / FPS, i = starts.findLastIndex(start => t > start - 1e-6), scene = scenes[i]!, next = scenes[i + 1];
  // A band covers the frame at each cut: the end of one scene is drawn under its first half, the start of the next under its second.
  const bands = (i && scene.band ? cover(t, starts[i]!, scene.band, i % 2 === 0) : "") + (next?.band ? cover(t, starts[i + 1]!, next.band, i % 2 === 1) : "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${filters}</defs>${scene.draw(t - starts[i]!, film)}${bands}</svg>`;
}

const chosen = scenes.findIndex(scene => scene.name === only);
const first = only ? Math.round(starts[chosen]! * FPS) : 0, count = Math.round((only ? scenes[chosen]!.beats * BEAT : seconds) * FPS);
const waiting = Array.from({ length: count }, (_, i) => first + i);
const file = (index: number) => String(index).padStart(5, "0");
await Promise.all(Array.from({ length: availableParallelism() }, async () => {
  for (let index = waiting.pop(); index !== undefined; index = waiting.pop()) {
    const drawing = join(work, file(index) + ".svg");
    await Bun.write(drawing, frame(index));
    await $`rsvg-convert ${drawing} -o ${work}/frames/${file(index)}.png`.env(env).quiet();
    rmSync(drawing);
  }
}));

const sound = join(work, "sound.wav");
const begins = (name: string) => starts[scenes.findIndex(scene => scene.name === name)]!;
await Bun.write(sound, track(scenes.flatMap((scene, i) => scene.cues.map(([at, kind]) => [starts[i]! + at, kind] as const)), seconds, begins("name"), begins("close")));
const look = "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709";
await $`ffmpeg -v error -y -framerate ${FPS} -start_number ${first} -i ${work}/frames/%05d.png -ss ${first / FPS} -i ${sound} -frames:v ${count} -vf ${look} -c:v libx264 -crf 15 -preset slow -c:a aac -b:a 192k -shortest -movflags +faststart ${out}`;
// The same cut without sound, to post if the sound doesn't suit.
if (!only) await $`ffmpeg -v error -y -i ${out} -an -c:v copy -movflags +faststart ${out.replace(/\.mp4$/, "-silent.mp4")}`;
console.log(out, (count / FPS).toFixed(1) + " seconds");
