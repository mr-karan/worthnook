// What the film's scenes are drawn with: timing, type that can be measured, and windows onto the recordings.
import { readFileSync } from "node:fs";
import { ink, ivory } from "./draw.ts";

export const W = 1920, H = 1080, FPS = 30;
/** The film runs at 120 beats a minute, and scenes change on a beat. */
export const BEAT = 0.5;

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const mix = (from: number, to: number, part: number) => from + (to - from) * part;
/** Whether [t] has come to [at]. A frame's time is a thirtieth that a number only comes close to, so a cut asks this and never compares. */
export const reached = (t: number, at: number) => t > at - 1e-6;
/** How far t is through the [length] seconds after [start], from 0 to 1. */
export const span = (t: number, start: number, length: number) => clamp((t - start) / length);
export const ease = {
  out: (p: number) => 1 - (1 - p) ** 3,
  in: (p: number) => p ** 3,
  inOut: (p: number) => p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2,
  expo: (p: number) => p >= 1 ? 1 : 1 - 2 ** (-10 * p),
  /** Overshoots by about a tenth, then settles. */
  pop: (p: number) => p >= 1 ? 1 : 1 - Math.exp(-7 * p) * Math.cos(9 * p),
};
/** A value that moves between keys [time, value] and rests outside them. */
export function path(t: number, keys: [number, number][], curve = ease.inOut) {
  if (t <= keys[0]![0]) return keys[0]![1];
  for (let i = 1; i < keys.length; i++) {
    const [at, value] = keys[i]!, [before, from] = keys[i - 1]!;
    if (t < at) return mix(from, value, curve((t - before) / (at - before)));
  }
  return keys.at(-1)![1];
}
/**
 * Where a recording is at [t]. Each run is [when it starts in the scene, where it starts in the recording, its speed],
 * so a scene can leave out a still stretch or hurry through typing.
 */
export function runs(t: number, list: [number, number, number?][]) {
  const [start, from, speed = 1] = list.findLast(run => reached(t, run[0])) ?? list[0]!;
  return from + Math.max(0, t - start) * speed;
}
/** The same numbers every run, so a frame never changes between renders. */
export function dice(seed: number) {
  return () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822507) ^ Math.imul(seed ^ (seed >>> 13), 3266489909)) >>> 0) / 2 ** 32;
}

const escape = (words: string) => words.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
let ids = 0;
const id = () => "n" + ids++;
const n = (value: number, places = 2) => value.toFixed(places);

// ── Type ─────────────────────────────────────────────────────────────────────

const families = {
  title: { family: "Bricolage Grotesque", weight: 800, tracking: -0.022 },
  text: { family: "Figtree", weight: 500, tracking: 0 },
  bold: { family: "Figtree", weight: 700, tracking: -0.005 },
  mono: { family: "Geist Mono", weight: 500, tracking: 0 },
};
export type Face = keyof typeof families;
const widths = new Map<Face, { em: number; advance(code: number): number }>();

/** Reads each character's width from the fonts faces() cut, so a pill can fit its label. */
export function readFaces(folder: string) {
  for (const face of Object.keys(families) as Face[]) {
    const file = readFileSync(`${folder}/fonts/${face}.ttf`), font = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const tables = new Map<string, number>();
    for (let i = 0; i < font.getUint16(4); i++) tables.set(file.toString("latin1", 12 + i * 16, 16 + i * 16), font.getUint32(20 + i * 16));
    const hmtx = tables.get("hmtx")!, wide = font.getUint16(tables.get("hhea")! + 34), cmap = tables.get("cmap")!;
    const glyphs = new Map<number, number>();
    for (let i = 0; i < font.getUint16(cmap + 2); i++) {
      const table = cmap + font.getUint32(cmap + 8 + i * 8), format = font.getUint16(table);
      if (format === 12) {
        for (let group = 0; group < font.getUint32(table + 12); group++) {
          const at = table + 16 + group * 12, first = font.getUint32(at), last = font.getUint32(at + 4), glyph = font.getUint32(at + 8);
          for (let code = first; code <= last; code++) glyphs.set(code, glyph + code - first);
        }
      } else if (format === 4) {
        const segments = font.getUint16(table + 6) / 2, ends = table + 14, starts = ends + segments * 2 + 2, deltas = starts + segments * 2, ranges = deltas + segments * 2;
        for (let segment = 0; segment < segments; segment++) {
          const first = font.getUint16(starts + segment * 2), last = font.getUint16(ends + segment * 2), range = font.getUint16(ranges + segment * 2);
          for (let code = first; code <= last && code < 0xffff; code++) {
            const glyph = range ? font.getUint16(ranges + segment * 2 + range + (code - first) * 2) : code;
            if (!glyphs.has(code) && (range === 0 || glyph)) glyphs.set(code, (glyph + font.getInt16(deltas + segment * 2)) & 0xffff);
          }
        }
      }
    }
    widths.set(face, { em: font.getUint16(tables.get("head")! + 18), advance: code => font.getUint16(hmtx + Math.min(glyphs.get(code) ?? 0, wide - 1) * 4) });
  }
}

export function measure(words: string, size: number, face: Face = "title") {
  const font = widths.get(face)!;
  let units = 0, count = 0;
  for (const letter of words) {
    units += font.advance(letter.codePointAt(0)!);
    count++;
  }
  return units / font.em * size + count * families[face].tracking * size;
}
/** The largest size, up to [most], at which every row fits in [wide]. */
export const fit = (rows: string[], wide: number, most: number, face: Face = "title") =>
  Math.min(most, ...rows.map(row => most * wide / measure(row, most, face)));

type Ink = { fill?: string; face?: Face; anchor?: "start" | "middle" | "end"; opacity?: number };
export function text(words: string, x: number, y: number, size: number, { fill = ink, face = "title", anchor = "start", opacity = 1 }: Ink = {}) {
  const { family, weight, tracking } = families[face];
  return `<text x="${n(x)}" y="${n(y)}" font-family="${family}" font-weight="${weight}" font-size="${n(size)}" letter-spacing="${n(tracking * size)}" ` +
    `fill="${fill}" text-anchor="${anchor}"${opacity < 1 ? ` opacity="${n(opacity, 3)}"` : ""} xml:space="preserve">${escape(words)}</text>`;
}

/** Shows [body] from [at] to [until] and gives it p, which runs 0 to 1 as it arrives, and q, 0 to 1 as it goes. */
export function during(t: number, at: number, until: number, body: (p: number, q: number) => string, arrive = 0.4, go = 0.16) {
  if (t < at || t >= until) return "";
  return body(span(t, at, arrive), span(t, until - go, go));
}

type Stay = { at: number; until: number };
type Words = Ink & Stay & { gap?: number; stagger?: number; mark?: { row: number; word: string; fill: string } };
/**
 * Lines of a headline. Each rises out of its own line, one after the other, and they leave together.
 * [mark] sweeps a highlighter behind one word.
 */
export function headline(t: number, rows: string[], x: number, y: number, size: number, { at, until, gap = 1.04, stagger = 0.07, mark, anchor = "start", ...look }: Words) {
  return rows.map((row, i) => during(t, at + i * stagger, until, (p, q) => {
    const clip = id(), base = y + i * size * gap, rise = (1 - ease.expo(p)) * size * 1.05 - ease.in(q) * size * 0.5;
    let pen = "";
    if (mark && mark.row === i) {
      const wide = measure(row, size), left = x - (anchor === "middle" ? wide / 2 : anchor === "end" ? wide : 0) + measure(row.slice(0, row.indexOf(mark.word)), size);
      const sweep = ease.out(span(t, at + i * stagger + 0.22, 0.32));
      pen = `<rect x="${n(left - size * 0.07)}" y="${n(base - size * 0.74)}" width="${n((measure(mark.word, size) + size * 0.14) * sweep)}" height="${n(size * 0.92)}" rx="${n(size * 0.14)}" fill="${mark.fill}"/>`;
    }
    return `<clipPath id="${clip}"><rect x="-100" y="${n(base - size * 0.9)}" width="${W + 200}" height="${n(size * 1.2)}"/></clipPath>` +
      `<g clip-path="url(#${clip})" opacity="${n(1 - q, 3)}"><g transform="translate(0 ${n(rise)})">${pen}${text(row, x, base, size, { anchor, ...look })}</g></g>`;
  }, 0.5)).join("");
}

/** A smaller line that fades up into place. */
export function line(t: number, words: string, x: number, y: number, size: number, { at, until, ...look }: Ink & Stay) {
  return during(t, at, until, (p, q) => `<g opacity="${n(ease.out(p) * (1 - q), 3)}" transform="translate(0 ${n((1 - ease.expo(p)) * 22)})">${text(words, x, y, size, { face: "text", ...look })}</g>`);
}

type Label = Stay & { fill: string; color?: string; face?: Face; turn?: number; pad?: number };
/** A label on a tilted pill that pops in, centered on (x, y). */
export function sticker(t: number, rows: string[], x: number, y: number, size: number, { at, until, fill, color = ink, face = "title", turn = -3, pad = 0.42 }: Label) {
  return during(t, at, until, (p, q) => {
    const wide = Math.max(...rows.map(row => measure(row, size, face))) + size * pad * 2, tall = rows.length * size * 1.02 + size * pad * 1.3;
    const scale = ease.pop(p) * (1 - ease.in(q));
    return `<g transform="translate(${n(x)} ${n(y)}) rotate(${n(turn + (1 - ease.out(p)) * -8)}) scale(${n(scale, 4)})">` +
      `<rect x="${n(-wide / 2 + 5)}" y="${n(-tall / 2 + 9)}" width="${n(wide)}" height="${n(tall)}" rx="${n(Math.min(tall, size * 1.5) * 0.3)}" fill="#0A1614" opacity="0.22"/>` +
      `<rect x="${n(-wide / 2)}" y="${n(-tall / 2)}" width="${n(wide)}" height="${n(tall)}" rx="${n(Math.min(tall, size * 1.5) * 0.3)}" fill="${fill}"/>` +
      rows.map((row, i) => text(row, 0, -tall / 2 + size * pad * 0.65 + size * 0.8 + i * size * 1.02, size, { fill: color, face, anchor: "middle" })).join("") + "</g>";
  }, 0.55, 0.14);
}

// ── Recordings ───────────────────────────────────────────────────────────────

export type Size = { w: number; h: number };
export type Box = { x: number; y: number; w: number; h: number; r?: number };
/** The part of a recording a window shows: its top left and its width, in the recording's pixels. */
export type Cam = { x?: number; y: number; w?: number };
export type Picture = { href: string; size: Size };
/** A recording. [marks] has when each moment its scene asked for happened, in seconds. */
export type Clip<Mark extends string = never> = { seconds: number; marks: Record<Mark, number>; size: Size; frame(time: number): Picture };

const rect = (box: Box, rest: string, grow = 0) =>
  `<rect x="${n(box.x - grow)}" y="${n(box.y - grow)}" width="${n(box.w + grow * 2)}" height="${n(box.h + grow * 2)}" rx="${n((box.r ?? 0) + grow)}" ${rest}/>`;

/** A window onto a recording. Whatever the recording doesn't cover is the app's own background. */
export function view({ href, size }: Picture, cam: Cam, box: Box, ground = "#F5F9F7") {
  const clip = id(), scale = box.w / (cam.w ?? size.w);
  return `<clipPath id="${clip}">${rect(box, "")}</clipPath><g clip-path="url(#${clip})">${rect(box, `fill="${ground}"`)}` +
    `<image href="${href}" width="${size.w}" height="${size.h}" transform="translate(${n(box.x - (cam.x ?? 0) * scale, 3)} ${n(box.y - cam.y * scale, 3)}) scale(${n(scale, 5)})"/></g>`;
}
/** Where a point of the recording lands on screen. */
export function spot(box: Box, cam: Cam, x: number, y: number, wide = 780) {
  const scale = box.w / (cam.w ?? wide);
  return { x: box.x + (x - (cam.x ?? 0)) * scale, y: box.y + (y - cam.y) * scale, scale };
}

export const shadow = (box: Box, { blur = 36, drop = 30, strength = 0.28, grow = 0 } = {}) =>
  rect({ ...box, y: box.y + drop }, `fill="#0A1614" opacity="${strength}" filter="url(#blur${blur})"`, grow);
/** The blurs shadow() can ask for. Every frame carries them. */
export const filters = [14, 36].map(blur => `<filter id="blur${blur}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="${blur}"/></filter>`).join("");

const EDGE = 14;
/** A phone whose screen looks into a recording. */
export const phone = (picture: Picture, cam: Cam, box: Box) =>
  shadow(box, { grow: EDGE, strength: 0.3 }) + rect(box, 'fill="#0D1513"', EDGE) + view(picture, cam, box) + rect(box, 'fill="none" stroke="#0D1513" stroke-width="2"', 1);

/** A piece of a recording on a card of its own, popping in over the scene. [from] is the piece, [to] its center and width on screen. */
export function closeup(t: number, picture: Picture, from: Box, to: { x: number; y: number; w: number }, { at, until, turn = -2 }: Stay & { turn?: number }) {
  return during(t, at, until, (p, q) => {
    const tall = to.w * from.h / from.w, box = { x: to.x - to.w / 2, y: to.y - tall / 2, w: to.w, h: tall, r: from.r ?? 26 };
    return placed(shadow(box, { blur: 14, drop: 14, strength: 0.3 }) + rect(box, 'fill="#FFFFFF"', 6) + view(picture, { x: from.x, y: from.y, w: from.w }, box, "#FFFFFF"),
      to.x, to.y, { scale: ease.pop(p) * (1 - ease.in(q)), turn: turn + (1 - ease.out(p)) * 5 });
  }, 0.5, 0.14);
}

/** Turns and scales [body] about (x, y), and moves it by (dx, dy). */
export const placed = (body: string, x: number, y: number, { scale = 1, turn = 0, dx = 0, dy = 0, opacity = 1 } = {}) =>
  `<g transform="translate(${n(x + dx)} ${n(y + dy)}) rotate(${n(turn, 3)}) scale(${n(scale, 4)}) translate(${n(-x)} ${n(-y)})"${opacity < 1 ? ` opacity="${n(opacity, 3)}"` : ""}>${body}</g>`;

/** Two rings that spread from a tap, from [from] across to [size]. */
export function ripple(t: number, at: number, x: number, y: number, { color = "#FFFFFF", size = 110, from = 10, weight = 12 } = {}) {
  return [0, 0.09].map(late => {
    const p = (t - at - late) / 0.55;
    return p < 0 || p > 1 ? "" : `<circle cx="${n(x)}" cy="${n(y)}" r="${n(mix(from, size, ease.out(p)))}" fill="none" stroke="${color}" stroke-width="${n(mix(weight, 1.5, p))}" opacity="${n(1 - p, 3)}"/>`;
  }).join("");
}

/** A marker drawn around something on screen, starting from its top left. */
export function ring(t: number, box: Box, { at, until, color, weight = 7 }: Stay & { color: string; weight?: number }) {
  return during(t, at, until, (p, q) => {
    const around = 2 * (box.w + box.h);
    return rect(box, `fill="none" stroke="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-dasharray="${n(around)}" stroke-dashoffset="${n(around * (1 - ease.inOut(p)))}" opacity="${n(1 - q, 3)}"`);
  }, 0.45);
}

// ── A chat with an agent ─────────────────────────────────────────────────────

/** What the person asks, in a bubble that pops up from its lower right corner at (right, top + its height). */
export function bubble(t: number, rows: string[], right: number, top: number, size: number, { at, until, fill = ivory, color = ink }: Stay & { fill?: string; color?: string }) {
  const pad = size * 0.5, wide = Math.max(...rows.map(row => measure(row, size, "bold"))) + pad * 2, tall = bubbleHeight(rows.length, size);
  return during(t, at, until, (p, q) => placed(
    `<rect x="${n(right - wide)}" y="${n(top)}" width="${n(wide)}" height="${n(tall)}" rx="${n(size * 0.55)}" fill="${fill}"/>` +
    `<path d="M${n(right - size * 0.8)} ${n(top + tall - size * 0.6)} h${n(size * 0.8)} v${n(size)} z" fill="${fill}"/>` +
    rows.map((row, i) => text(row, right - wide + pad, top + pad * 0.82 + size * 0.86 + i * size * 1.2, size, { face: "bold", fill: color })).join(""),
    right, top + tall, { scale: mix(0.7, 1, ease.pop(p)), opacity: ease.out(span(p, 0, 0.5)) * (1 - q), dy: -q * 30 }), 0.45);
}
export const bubbleHeight = (rows: number, size: number) => size * 0.5 * 1.64 + rows * size * 1.2;

/** A tool the agent calls. It spins until [done], then shows a tick. */
export function tool(t: number, name: string, x: number, y: number, { at, until, done, color, fill, size = 30 }: Stay & { done: number; color: string; fill: string; size?: number }) {
  return during(t, at, until, (p, q) => {
    const tall = size * 2.1, wide = measure(name, size, "mono") + tall * 1.45, middle = y + tall / 2, icon = x + tall * 0.55, r = size * 0.42;
    const turn = (t - at) * 540, tick = ease.pop(span(t, done, 0.4));
    const sign = t < done
      ? `<path d="M${n(icon + r)} ${n(middle)} A${r} ${r} 0 1 1 ${n(icon)} ${n(middle - r)}" fill="none" stroke="${color}" stroke-width="${n(size * 0.14)}" stroke-linecap="round" transform="rotate(${n(turn)} ${n(icon)} ${n(middle)})"/>`
      : placed(`<circle cx="${n(icon)}" cy="${n(middle)}" r="${n(r * 1.25)}" fill="${color}"/><path d="M${n(icon - r * 0.55)} ${n(middle + r * 0.05)} l${n(r * 0.4)} ${n(r * 0.42)} l${n(r * 0.75)} ${n(-r * 0.85)}" fill="none" stroke="${fill}" stroke-width="${n(size * 0.15)}" stroke-linecap="round" stroke-linejoin="round"/>`,
        icon, middle, { scale: tick });
    return `<g opacity="${n(ease.out(p) * (1 - q), 3)}" transform="translate(${n((1 - ease.expo(p)) * -26)} 0)"><rect x="${n(x)}" y="${n(y)}" width="${n(wide)}" height="${n(tall)}" rx="${n(tall / 2)}" fill="${fill}"/>` +
      sign + text(name, x + tall * 1.05, middle + size * 0.34, size, { face: "mono", fill: color }) + "</g>";
  }, 0.3);
}

// ── Set dressing ─────────────────────────────────────────────────────────────

/** Bits of paper thrown up from (x, y) at [at]. */
export function confetti(t: number, at: number, x: number, y: number, colors: string[], count = 70, seed = 7) {
  const age = t - at;
  if (age < 0 || age > 1.25) return "";
  const roll = dice(seed);
  return Array.from({ length: count }, (_, i) => {
    const angle = -Math.PI / 2 + (roll() - 0.5) * 2.6, speed = 700 + roll() * 1100, size = 18 + roll() * 24, spin = (roll() - 0.5) * 900;
    const px = x + Math.cos(angle) * speed * age * (1 - age * 0.25), py = y + Math.sin(angle) * speed * age + 2200 * age * age;
    return `<rect x="${n(-size / 2, 1)}" y="${n(-size / 4, 1)}" width="${n(size, 1)}" height="${n(size / 2, 1)}" rx="3" fill="${colors[i % colors.length]}" ` +
      `opacity="${n(clamp((1.25 - age) * 4), 3)}" transform="translate(${n(px, 1)} ${n(py, 1)}) rotate(${n(spin * age, 1)})"/>`;
  }).join("");
}

export const ground = (fill: string) => `<rect width="${W}" height="${H}" fill="${fill}"/>`;

/** A slanted band that crosses the whole frame and covers it at [at], where one scene gives way to the next. */
export function cover(t: number, at: number, fill: string, back = false) {
  const p = (t - at) / 0.44 + 0.5;
  if (p <= 0 || p >= 1) return "";
  const lean = 260, wide = W + lean * 2, travel = wide + W, left = -wide + travel * (p < 0.5 ? ease.in(p * 2) / 2 : 1 - ease.in((1 - p) * 2) / 2);
  const x = back ? W - left - wide : left;
  return `<path d="M${n(x + lean)} 0 H${n(x + wide)} L${n(x + wide - lean)} ${H} H${n(x)} Z" fill="${fill}"/>`;
}
export { ink, ivory };
