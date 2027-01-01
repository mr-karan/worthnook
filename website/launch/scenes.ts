// The launch film's cut: each scene, its words, and where its camera looks in the recordings. See README.md.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ink, ivory } from "./draw.ts";
import {
  type Box, type Cam, type Clip, type Picture, H, W, bubble, bubbleHeight, closeup, confetti, during, ease, fit, ground, headline, line, measure,
  mix, path, phone, placed, reached, ring, ripple, runs, shadow, span, spot, sticker, text, tool, view,
} from "./motion.ts";
import type { Sound } from "./sound.ts";

export type Film = {
  /** A recording, and the moments in it that the scene times itself by. */
  clip<Mark extends string = never>(name: string, ...marks: Mark[]): Clip<Mark> & { agent?: Said[] };
  still(name: string): Picture;
};
type Said = { name: string; arguments: any; reply: any };
export type Scene = {
  name: string;
  beats: number;
  /** The color of the band that wipes this scene in. The first scene has none. */
  band?: string;
  /** Sounds, each at a time in the scene. */
  cues: [number, Sound][];
  draw(t: number, film: Film): string;
};

// The app's own colors (original.css), and the sun from its valley picture.
const teal = "#0A6E58", deep = "#06544B", night = "#0C322E", mint = "#9BF1C1", softMint = "#CFF1E0", sun = "#FFDF91", softSun = "#F9E4A3",
  peach = "#FED7CD", coral = "#FFB09D", pale = "#CBE8E8", quiet = "#52605B";

const root = resolve(import.meta.dir, "../..");
const alcoves = readFileSync(resolve(root, "brand/worthnook-mark.svg"), "utf8").match(/<path[^>]*>/g)!.join("");
const valley = readFileSync(resolve(root, "server/webapp/src/assets/valley.svg"), "utf8").replace("<svg ", `<svg x="-480" y="461" width="2400" height="619.4" `);
const mark = (x: number, y: number, size: number, fill: string) =>
  `<svg x="${x}" y="${y}" width="${size * 0.95}" height="${size}" viewBox="170 104 684 720"><g fill="${fill}">${alcoves}</g></svg>`;
/** The mark and the name, small, where every scene with the product keeps them. */
const lockup = (fill: string) => mark(LEFT, 62, 50, fill) + text("Worthnook", LEFT + 60, 101, 40, { fill });

const LEFT = 104;
/** The phone's screen. It runs off the bottom of the frame. */
const SCREEN: Box = { x: 946, y: 96, w: 880, h: 1100, r: 56 };
/** How wide a headline may be before it meets the phone. */
const ROOM = SCREEN.x - LEFT - 84;
const ever = 99;

/** The phone, rising into place as its scene opens. */
const device = (t: number, picture: Picture, cam: Cam, from = 0.03) =>
  placed(phone(picture, cam, SCREEN), SCREEN.x + SCREEN.w / 2, H, { dy: (1 - ease.expo(span(t, from, 0.6))) * 260 });
/** A point of the recording, on the phone's screen. */
const on = (cam: Cam, x: number, y: number) => spot(SCREEN, cam, x, y);
/** A part of the recording, as a box on the phone's screen, a little larger than the part. */
function around(cam: Cam, x: number, y: number, w: number, h: number, grow = 8): Box {
  const from = on(cam, x, y);
  return { x: from.x - grow, y: from.y - grow, w: w * from.scale + grow * 2, h: h * from.scale + grow * 2, r: 18 };
}

/** Draws [body] only where the phone's screen is. */
const within = (body: string) =>
  `<clipPath id="screen"><rect x="${SCREEN.x}" y="${SCREEN.y}" width="${SCREEN.w}" height="${SCREEN.h}" rx="${SCREEN.r}"/></clipPath><g clip-path="url(#screen)">${body}</g>`;

/** The agent's side of a chat, under what it was asked: its name and the tools it calls, each [name, when, when it is done]. */
function calls(t: number, top: number, list: [string, number, number][], until: number, how = "") {
  return text("Claude", LEFT, top + 84, 40, { fill: mint }) +
    (how ? text(how, LEFT + measure("Claude", 40) + 18, top + 84, 30, { fill: pale, face: "text", opacity: 0.75 }) : "") +
    list.map(([name, at, done], i) => tool(t, name, LEFT, top + 114 + i * 78, { at, until, done, color: mint, fill: "#1A4C45" })).join("");
}

type Say = { at: number; until: number; fill?: string; most?: number; top?: number; mark?: { row: number; word: string; fill: string } };
/** A headline in the column beside the phone, and a line under it. */
function say(t: number, rows: string[], { at, until, fill = ink, most = 132, top = 452, mark }: Say, under?: string, underFill = quiet) {
  const size = fit(rows, ROOM, most), foot = top + (rows.length - 1) * size * 1.04;
  return headline(t, rows, LEFT, top, size, { at, until, fill, mark }) +
    (under ? line(t, under, LEFT + 4, foot + 84, 46, { at: at + 0.22, until, fill: underFill }) : "");
}

/** What the agent was asked and answered in a recording, so the film can't show a number the ledger didn't give. */
function said(film: Film) {
  const calls = film.clip("trip").agent!, find = (name: string, nth = 0) => calls.filter(call => call.name === name)[nth]!;
  const tagged = find("tag_matching_transactions").reply.changedCount as number;
  const total = find("search_transactions", 1).reply.totals as { spendingCents: number; count: number };
  const entry = find("create_transaction").arguments.body as { payeeName: string; amountCents: number; tags: string[] };
  const report = find("create_saved_report").reply.report.name as string;
  return { tagged, tag: entry.tags[0]!, payee: entry.payeeName, paid: rupees(-entry.amountCents / 100), total: rupees(total.spendingCents / 100), purchases: total.count, report };
}
const rupees = (amount: number) => "₹" + Math.round(amount).toLocaleString("en-IN");

// ── 1. The agent tags a trip ─────────────────────────────────────────────────

const ask: Scene = {
  name: "ask", beats: 7,
  cues: [[0.3, "tick"], [1, "pop"], [1.1, "ding"], [1.45, "tick"]],
  draw(t, film) {
    const clip = film.clip("tag", "tagged"), { tagged, tag } = said(film), landed = 1;
    const look = (at: number) => ({ y: path(at, [[landed + 0.35, 104], [landed + 1.75, 1050]]) }), cam = look(t);
    // Where each tag is in the recording. A highlighter goes over it, and it rings once it is on screen.
    const tags = [[410, 336], [307, 534], [369, 732], [378, 1010], [306, 1208], [410, 1406], [369, 1604], [410, 1802]] as const;
    const marked = within(tags.map(([x, y]) => {
      const box = around(cam, x - 40, y - 21, 80, 42, 3);
      return `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${box.h / 2}" fill="#FFD43B" opacity="${span(t, landed, 0.1)}" style="mix-blend-mode:multiply"/>`;
    }).join(""));
    const rings = tags.map(([x, y], i) => {
      let at = landed + i * 0.05;
      while (at < landed + 2 && on(look(at), x, y).y > H - 90) at += 1 / 30;
      const here = on(cam, x, y);
      return ripple(t, at, here.x, here.y, { color: "#E8A400", size: 84, from: 34, weight: 6 });
    }).join("");
    const top = 236, size = 68, foot = top + bubbleHeight(2, size);
    return ground(night) + lockup(ivory) +
      bubble(t, ["Tag everything from", "the Goa trip."], LEFT + ROOM + 20, top, size, { at: -1, until: ever }) +
      calls(t, foot, [["tag_matching_transactions", 0.3, landed]], ever, "over MCP") +
      line(t, `Done. ${tagged} transactions tagged ${tag}.`, LEFT, foot + 264, 48, { at: landed + 0.45, until: ever, fill: ivory }) +
      phone(clip.frame(clip.marks.tagged + t - landed), cam, SCREEN) + marked + rings +
      sticker(t, [`${tagged} tagged`], SCREEN.x - 198, 912, 100, { at: landed + 0.1, until: ever, fill: sun, turn: -6 });
  },
};

// ── 2. The name ──────────────────────────────────────────────────────────────

const card = (t: number, under: string, lift = 0) => {
  const size = 176, wide = measure("Worthnook", size), left = (W - wide - 190) / 2;
  return ground(deep) + valley +
    `<defs><linearGradient id="fade" x2="0" y2="1"><stop stop-color="${deep}"/><stop offset="1" stop-color="${deep}" stop-opacity="0"/></linearGradient></defs>` +
    `<rect y="460" width="${W}" height="340" fill="url(#fade)"/>` +
    placed(mark(left, 146 - lift, 168, ivory), left + 80, 230 - lift, { scale: ease.pop(span(t, 0.05, 0.5)) }) +
    headline(t, ["Worthnook"], left + 190, 290 - lift, size, { at: 0.1, until: ever, fill: ivory }) +
    line(t, under, W / 2, 392 - lift, 54, { at: 0.38, until: ever, fill: pale, anchor: "middle" });
};
const name: Scene = {
  name: "name", beats: 4, band: mint,
  cues: [[0, "whoosh"], [0.1, "hit"]],
  draw: t => card(t, "The budget app you host yourself."),
};

// ── 3. Payday ────────────────────────────────────────────────────────────────

const payday: Scene = {
  name: "payday", beats: 8, band: sun,
  cues: [[0, "whoosh"], [0.75, "tap"], [1.25, "pop"], [2.25, "tap"], [2.5, "ding"]],
  draw(t, film) {
    const clip = film.clip("plan", "tap", "apply", "done"), { tap, apply, done } = clip.marks;
    // Both taps land on a beat. The plan is in the ledger a moment after the second.
    const shot = clip.frame(runs(t, [[0, tap - 0.75], [1.85, apply - 0.4]])), planned = 2.25 + done - apply;
    const cam = { y: path(t, [[0.95, 0], [1.45, 690], [planned, 690], [planned + 0.45, 0]]) };
    const button = on(cam, 605, 428), hero = on(cam, 390, 450);
    return ground(ivory) + lockup(teal) +
      say(t, ["Payday."], { at: 0.08, until: 0.75, most: 168, top: 520 }) +
      say(t, ["Two taps", "plan it."], { at: 0.8, until: planned }, "Bills and goals first.") +
      say(t, ["Every rupee", "has a job."], { at: planned + 0.05, until: ever, mark: { row: 1, word: "job", fill: sun } }) +
      device(t, shot, cam) + ripple(t, 0.75, button.x, button.y, { color: sun }) +
      confetti(t, planned + 0.1, hero.x, hero.y + 40, [teal, sun, coral, mint, ink]);
  },
};

// ── 4. Log a purchase ────────────────────────────────────────────────────────

const log: Scene = {
  name: "log", beats: 10, band: teal,
  cues: [[0, "whoosh"], [0.3, "keys"], [0.95, "keys"], [1.5, "pop"], [1.75, "tick"], [3.25, "tap"], [3.6, "ding"]],
  draw(t, film) {
    const clip = film.clip("log", "amount", "remembered", "saved"), { amount, remembered } = clip.marks;
    // The typing runs at twice its speed. The last run starts once the sheet has closed, and leaves out the form emptying itself.
    const saved = 3.25, shot = clip.frame(runs(t, [[0, amount - 0.45, 2], [1.3, remembered - 0.2], [saved, clip.marks.saved + 0.07]]));
    const cam = { y: reached(t, saved) ? 0 : 300 };
    return ground(softMint) + lockup(teal) +
      say(t, ["Log it in", "seconds."], { at: 0.08, until: 1.45 }) +
      say(t, ["It remembers", "the category."], { at: 1.5, until: saved - 0.05 }) +
      say(t, ["And see", "what's left."], { at: saved, until: ever, mark: { row: 1, word: "left", fill: sun } }) +
      device(t, shot, cam) +
      ring(t, around(cam, 182, 815, 189, 46), { at: 1.55, until: saved, color: "#E0563B" }) +
      sticker(t, ["No AI needed"], 640, 790, 76, { at: 1.75, until: saved - 0.05, fill: ink, color: sun, turn: -5 }) +
      closeup(t, shot, { x: 52, y: 1314, w: 410, h: 178, r: 24 }, { x: 660, y: 850, w: 660 }, { at: saved + 0.3, until: ever, turn: -3 });
  },
};

// ── 5. What if? ──────────────────────────────────────────────────────────────

const whatIf: Scene = {
  name: "what-if", beats: 8, band: ink,
  cues: [[0, "whoosh"], [0.5, "keys"], [1.5, "tap"], [1.75, "pop"], [2.2, "ding"]],
  draw(t, film) {
    const clip = film.clip("what-if", "price", "answer"), { price, answer } = clip.marks;
    const shot = clip.frame(runs(t, [[0, price - 1.3], [1.5, answer]]));
    const cam = { y: reached(t, 1.5) ? path(t, [[1.5, 520], [4, 470]], ease.out) : 770 };
    return ground(softSun) + lockup(teal) +
      say(t, ["Want that", "new phone?"], { at: 0.08, until: 1.5 }) +
      say(t, ["Your vacation", "slips."], { at: 1.55, until: ever }, "Ask before you buy.") +
      device(t, shot, cam) +
      ring(t, around(cam, 44, 1200, 470, 36, 4), { at: 1.9, until: ever, color: "#E0563B" }) +
      sticker(t, ["210 days later"], 520, 800, 92, { at: 2.05, until: ever, fill: ink, color: sun, turn: -5 });
  },
};

// ── 6. Bills ─────────────────────────────────────────────────────────────────

const bills: Scene = {
  name: "bills", beats: 6, band: coral,
  cues: [[0, "whoosh"], [1, "tap"], [1.1, "ding"], [1.75, "tick"]],
  draw(t, film) {
    // Down to the button for the tap, then back up to the total it changed.
    const clip = film.clip("bills", "tap", "paid"), tapped = 1, paid = tapped + clip.marks.paid - clip.marks.tap;
    const cam = { y: path(t, [[0.4, 236], [0.85, 330], [paid + 0.1, 330], [paid + 0.6, 250]]) }, button = on(cam, 563, 1126);
    return ground(pale) + lockup(teal) +
      say(t, ["What's left", "to pay?"], { at: 0.08, until: tapped }) +
      say(t, ["Tap.", "Paid."], { at: tapped + 0.05, until: ever, most: 168, mark: { row: 1, word: "Paid", fill: mint } }, "It reminds you before the next one.") +
      device(t, clip.frame(clip.marks.paid + t - paid), cam) + ripple(t, tapped, button.x, button.y, { color: teal }) +
      ring(t, around(cam, 58, 358, 224, 70), { at: paid + 0.6, until: ever, color: sun });
  },
};

// ── 7. The agent again: add, total, and the way back ─────────────────────────

const agent: Scene = {
  name: "agent", beats: 21, band: sun,
  cues: [[0, "whoosh"], [0, "break"], [0.1, "pop"], [0.55, "tick"], [1, "ding"], [3.05, "pop"], [3.45, "tick"], [3.8, "tick"], [4.3, "ding"], [5, "tap"],
    [6.5, "whoosh"], [7.05, "tick"], [7.2, "tick"], [7.35, "tick"], [8.5, "tap"], [8.8, "ding"]],
  draw(t, film) {
    const facts = said(film), size = 56, right = LEFT + ROOM + 20, top = 214, foot = top + bubbleHeight(2, size);
    // It adds a purchase, then it totals the trip, and then History shows what it did and takes some of it back.
    const total = 3, history = 6.5;
    let chat = "", screen = "";
    if (!reached(t, total)) {
      const clip = film.clip("add", "logged"), cam = { y: 104 };
      chat = bubble(t, [`Add ${facts.payee},`, `${facts.paid} cash. Same trip.`], right, top, size, { at: 0.1, until: total }) +
        calls(t, foot, [["create_transaction", 0.55, 1]], total) +
        line(t, `Logged under Eating out, tagged ${facts.tag}.`, LEFT, foot + 258, 46, { at: 1.2, until: total, fill: ivory });
      screen = device(t, clip.frame(clip.marks.logged + t - 1), cam) +
        ring(t, around(cam, 40, 204, 700, 174, 0), { at: 1.02, until: total, color: sun, weight: 8 });
    } else if (!reached(t, history)) {
      const clip = film.clip("trip", "saved", "tap", "report"), { saved, tap, report } = clip.marks, opens = total + 2 + report - tap, open = reached(t, opens);
      // The report is further down its page than the list it was chosen from, so the camera moves as it opens.
      const cam = { y: open ? path(t, [[opens + 0.35, 440], [opens + 1.15, 660]]) : 0 }, row = on(cam, 120, 540);
      chat = bubble(t, ["What did the trip cost?", "Save it as a report."], right, top, size, { at: total + 0.05, until: history }) +
        calls(t, foot, [["search_transactions", total + 0.45, total + 0.8], ["create_saved_report", total + 0.8, total + 1.25]], history) +
        headline(t, [facts.total], LEFT, foot + 408, 140, { at: total + 1.3, until: history, fill: mint }) +
        line(t, `across ${facts.purchases} purchases. Saved as “${facts.report}”.`, LEFT + 4, foot + 480, 44, { at: total + 1.5, until: history, fill: ivory });
      screen = phone(clip.frame(runs(t, [[total, saved - 1.25], [opens - 0.3, report - 0.3]])), cam, SCREEN) +
        (open ? "" : ripple(t, total + 1.9, row.x, row.y, { color: teal }));
    } else {
      const clip = film.clip("undo", "tap", "undone"), tapped = history + 2, undone = tapped + clip.marks.undone - clip.marks.tap, back = reached(t, undone);
      // Undoing adds an entry at the top of History. The camera moves down by its height, so the entry that was tapped stays where it is.
      const added = 370, cam = { y: back ? 240 + added : 240 }, button = on(cam, 646, back ? 722 + added : 722);
      const shot = clip.frame(clip.marks.undone + t - undone);
      chat = say(t, ["Every change", "has a name."], { at: history + 0.05, until: tapped, fill: ivory }) +
        say(t, ["One tap", `undoes all ${facts.tagged}.`], { at: tapped + 0.05, until: ever, fill: ivory, mark: { row: 1, word: "undoes", fill: teal } });
      screen = phone(shot, cam, SCREEN) +
        [382, 607, 978].map((y, i) => ring(t, around(cam, 64, y - 25, 100, 50, 4), { at: history + 0.55 + i * 0.15, until: tapped, color: "#E8A400" })).join("") +
        ripple(t, tapped, button.x, button.y, { color: teal }) +
        ring(t, around(cam, 582, 1048, 128, 44, 6), { at: undone + 0.4, until: ever, color: "#E8A400" }) +
        closeup(t, shot, { x: 52, y: 1940, w: 400, h: 78, r: 22 }, { x: 640, y: 880, w: 700 }, { at: undone + 0.3, until: ever, turn: -3 });
    }
    return ground(night) + lockup(ivory) + chat + screen;
  },
};

// ── 8. Everything else, quickly ──────────────────────────────────────────────

const TILE = { w: (W - 112 - 48) / 3, h: (H - 112 - 24) / 2 };
type Tile = { rows: string[]; fill: string; color?: string; from: Cam; picture(t: number, film: Film): Picture; over?(t: number, box: Box, cam: Cam): string };
const tiles: Tile[] = [
  {
    rows: ["Goals with a", "finish date"], fill: softMint, from: { x: 56, y: 975, w: 470 },
    // The new date arrives 0.8 seconds in, where its ring is, however long the server took to work it out.
    picture(t, film) {
      const clip = film.clip("goals", "tap", "sooner"), { tap, sooner } = clip.marks;
      return clip.frame(t < 0.7 ? Math.min(tap - 0.35 + t, sooner - 0.1) : sooner - 0.1 + t - 0.7);
    },
    over: (t, box, cam) => ring(t, ((at) => ({ x: at.x - 8, y: at.y - 8, w: 330 * at.scale + 16, h: 50 * at.scale + 16, r: 16 }))(spot(box, cam, 84, 1134)), { at: 0.8, until: ever, color: "#E0563B", weight: 6 }),
  },
  { rows: ["Cash flow for", "every account"], fill: sun, from: { x: 36, y: 572, w: 690 }, picture: (_, film) => film.still("cash-flow") },
  { rows: ["One budget for", "the household"], fill: peach, from: { x: 40, y: 770, w: 540 }, picture: (_, film) => film.still("household") },
  { rows: ["Import from", "Actual or a CSV"], fill: pale, from: { x: 62, y: 588, w: 700 }, picture: (_, film) => film.still("import") },
  {
    rows: ["Four looks,", "light or dark"], fill: ink, color: ivory, from: { x: 0, y: 128, w: 780 },
    picture: (t, film) => film.still("looks-" + ["original-light", "ledger-dark", "soft-light", "plain-dark", "ledger-light", "original-dark", "plain-light", "soft-dark"][Math.floor(Math.max(0, t) / 0.25) % 8]),
  },
  { rows: ["Build a screen", "for your wall"], fill: teal, color: ivory, from: { x: 12, y: 14, w: 800 }, picture: (_, film) => film.still("apps") },
];
const more: Scene = {
  name: "more", beats: 9, band: teal,
  cues: [[0, "whoosh"], [0.1, "pop"], [0.35, "pop"], [0.6, "pop"], [1.1, "pop"], [1.35, "pop"], [1.6, "pop"]],
  draw(t, film) {
    return ground(ivory) + tiles.map((tile, i) => {
      // One row, a beat's rest, then the other.
      const at = 0.1 + (i % 3) * 0.25 + Math.floor(i / 3), x = 56 + (i % 3) * (TILE.w + 24), y = 56 + Math.floor(i / 3) * (TILE.h + 24);
      return during(t, at, ever, p => {
        const inside: Box = { x: x + 36, y: y + 176, w: TILE.w - 36 + 40, h: TILE.h - 176 + 40, r: 22 }, clip = `tile${i}`;
        return placed(
          `<clipPath id="${clip}"><rect x="${x}" y="${y}" width="${TILE.w}" height="${TILE.h}" rx="40"/></clipPath>` +
          `<g clip-path="url(#${clip})"><rect x="${x}" y="${y}" width="${TILE.w}" height="${TILE.h}" fill="${tile.fill}"/>` +
          tile.rows.map((row, r) => text(row, x + 36, y + 78 + r * 54, 50, { fill: tile.color ?? ink })).join("") +
          shadow(inside, { blur: 14, drop: 10, strength: 0.22 }) + view(tile.picture(t - at, film), tile.from, inside) + (tile.over?.(t - at, inside, tile.from) ?? "") + "</g>",
          x + TILE.w / 2, y + TILE.h / 2, { scale: mix(0.55, 1, ease.pop(p)), opacity: ease.out(span(p, 0, 0.4)) });
      }, 0.5);
    }).join("");
  },
};

// ── 9. Where it runs ─────────────────────────────────────────────────────────

const host: Scene = {
  name: "host", beats: 8, band: sun,
  cues: [[0, "whoosh"], [0, "break"], [0.3, "keys"], [0.75, "keys"], [1.25, "tick"], [1.5, "pop"], [1.75, "pop"], [2, "pop"], [2.25, "pop"]],
  draw(t) {
    const typed = "docker compose up -d --wait".slice(0, Math.round(span(t, 0.3, 0.8) * 27)), size = 50, box: Box = { x: 900, y: 250, w: 1120, h: 400, r: 34 };
    const caret = box.x + 56 + measure("$ " + typed, size, "mono") + 8, up = 1.25;
    const pills: [string, string, number, number, number][] = [["Open source", mint, 1105, 655, -3], ["One SQLite file", sun, 1585, 672, 2], ["No bank login", coral, 1120, 815, -1.5], ["Works with AI off", pale, 1620, 826, 2.5]];
    return ground(ink) + lockup(ivory) +
      say(t, ["Runs on", "your server."], { at: 0.08, until: ever, fill: ivory }) +
      placed(shadow(box, { strength: 0.5 }) + `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${box.r}" fill="#0A1211" stroke="#2C3B37" stroke-width="2"/>` +
        [0, 1, 2].map(i => `<circle cx="${box.x + 58 + i * 40}" cy="${box.y + 60}" r="12" fill="#2C3B37"/>`).join("") +
        text("$ " + typed, box.x + 56, box.y + 200, size, { face: "mono", fill: ivory }) +
        (t < up ? `<rect x="${caret}" y="${box.y + 156}" width="24" height="56" fill="${mint}"/>` : "") +
        // What Compose prints once the container in docker-compose.yml is up and answering.
        during(t, up, ever, p => `<g opacity="${ease.out(p)}"><path d="M${box.x + 60} ${box.y + 272} l12 13 l22 -26" fill="none" stroke="${mint}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>` +
          text("Container worthnook  Healthy", box.x + 116, box.y + 288, 40, { face: "mono", fill: mint }) + "</g>", 0.2),
        box.x + box.w / 2, box.y + box.h / 2, { scale: mix(0.8, 1, ease.pop(span(t, 0.05, 0.5))), opacity: ease.out(span(t, 0.05, 0.2)) }) +
      pills.map(([words, fill, x, y, turn], i) => sticker(t, [words], x, y, 58, { at: 1.5 + i * 0.25, until: ever, fill, face: "bold", turn, pad: 0.6 })).join("");
  },
};

// ── 10. The name again ───────────────────────────────────────────────────────

const close: Scene = {
  name: "close", beats: 6, band: mint,
  cues: [[0, "whoosh"], [0.1, "hit"], [0.75, "pop"]],
  // Lifted, so that the address sits in the sky above the valley's birds.
  draw: t => card(t, "Give every rupee a job.", 64) +
    sticker(t, ["worthnook.app"], W / 2, 432, 70, { at: 0.75, until: ever, fill: ivory, color: deep, turn: -2, pad: 0.55 }),
};

export const scenes = [ask, name, payday, log, whatIf, bills, agent, more, host, close];
