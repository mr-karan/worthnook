// The film's sound, made here from nothing but arithmetic: four chords at 120 beats a minute, and a noise for each thing that happens on screen.
import { BEAT, dice } from "./motion.ts";

/** A noise a scene asks for. "break" is no noise: the drums and the bass rest for four beats after it. */
export type Sound = "tick" | "pop" | "ding" | "whoosh" | "tap" | "keys" | "hit" | "break";

const RATE = 48000, TAU = Math.PI * 2;
const pitch = (note: number) => 440 * 2 ** ((note - 69) / 12);
// C, G, A minor and F, two beats each. Notes are MIDI numbers: 60 is middle C.
const chords = [[48, 52, 55], [43, 47, 50], [45, 48, 52], [41, 45, 48]];

/**
 * The whole track as a WAV file. The chords start at [from] seconds, where the film shows its name,
 * and come home at [until], where it shows the name again.
 */
export function track(cues: (readonly [number, Sound])[], seconds: number, from: number, until: number) {
  const length = Math.round(seconds * RATE), left = new Float32Array(length), right = new Float32Array(length), roll = dice(11);
  /** Adds one voice: [wave] gives its value [t] seconds after it starts. [pan] runs from -1 on the left to 1 on the right. */
  const put = (at: number, lasts: number, gain: number, pan: number, wave: (t: number) => number) => {
    const start = Math.round(at * RATE), toLeft = gain * Math.cos((pan + 1) * Math.PI / 4), toRight = gain * Math.sin((pan + 1) * Math.PI / 4);
    for (let i = Math.max(0, -start); i < lasts * RATE && start + i < length; i++) {
      const value = wave(i / RATE);
      left[start + i]! += value * toLeft;
      right[start + i]! += value * toRight;
    }
  };
  /** Noise with its low end taken off. A higher [keep] lets more of the low end through. */
  const hiss = (keep: number) => {
    let low = 0;
    return () => {
      const white = roll() * 2 - 1;
      low += (white - low) * keep;
      return white - low;
    };
  };
  const swell = (t: number, rise: number) => Math.min(1, t / rise);

  const kick = (at: number, gain = 1) => put(at, 0.5, 0.62 * gain, 0, t =>
    Math.sin(TAU * (46 * t + 120 * 0.028 * (1 - Math.exp(-t / 0.028)))) * Math.exp(-t / 0.1) * swell(t, 0.002));
  const clap = (at: number, gain = 1) => {
    const noise = hiss(0.12);
    put(at, 0.2, 0.2 * gain, 0.1, t => noise() * (Math.exp(-t / 0.05) + [0, 0.011, 0.023].reduce((sum, late) => sum + (t > late ? Math.exp(-(t - late) / 0.004) : 0), 0)) * 0.5);
  };
  const hat = (at: number, gain = 1, pan = 0.25) => {
    const noise = hiss(0.5);
    put(at, 0.08, 0.12 * gain, pan, t => noise() * Math.exp(-t / 0.018));
  };
  const bass = (at: number, note: number, lasts: number, gain = 1) => {
    const f = pitch(note);
    put(at, lasts + 0.06, 0.32 * gain, 0, t => Math.tanh(1.6 * (Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * 2 * f * t) + 0.1 * Math.sin(TAU * 3 * f * t))) *
      swell(t, 0.006) * Math.exp(-t / 0.3) * Math.min(1, (lasts + 0.06 - t) / 0.05));
  };
  /** A struck wooden bar: a clear note with a knock at the front. */
  const pluck = (at: number, note: number, gain = 1, pan = 0) => {
    const f = pitch(note);
    put(at, 0.9, 0.27 * gain, pan, t => (Math.sin(TAU * f * t) * Math.exp(-t / 0.17) + 0.28 * Math.sin(TAU * 4 * f * t) * Math.exp(-t / 0.045) + 0.1 * Math.sin(TAU * 9.2 * f * t) * Math.exp(-t / 0.015)) * swell(t, 0.002));
  };
  const pad = (at: number, notes: number[], lasts: number, gain = 1) => notes.forEach((note, i) => {
    const f = pitch(note);
    put(at, lasts + 0.5, 0.055 * gain, [-0.5, 0.5, 0][i % 3]!, t => (Math.sin(TAU * f * 1.002 * t) + Math.sin(TAU * f * 0.998 * t) + 0.3 * Math.sin(TAU * 2 * f * t)) *
      swell(t, 0.18) * Math.min(1, (lasts + 0.5 - t) / 0.5));
  });
  const bell = (at: number, note: number, gain = 1, pan = 0) => {
    const f = pitch(note);
    put(at, 1.4, 0.13 * gain, pan, t => (Math.sin(TAU * f * t) * Math.exp(-t / 0.35) + 0.35 * Math.sin(TAU * 2.76 * f * t) * Math.exp(-t / 0.12) + 0.15 * Math.sin(TAU * 5.4 * f * t) * Math.exp(-t / 0.05)) * swell(t, 0.002));
  };
  const tick = (at: number, gain = 1, pan = 0) => {
    const noise = hiss(0.6);
    put(at, 0.03, 0.16 * gain, pan, t => (noise() * 0.6 + Math.sin(TAU * 2900 * t)) * Math.exp(-t / 0.005));
  };
  const noises: Record<Exclude<Sound, "break">, (at: number) => void> = {
    tick: at => tick(at, 1, -0.3),
    pop: at => put(at, 0.14, 0.24, -0.2, t => Math.sin(TAU * (520 * t + 2600 * t * t)) * Math.exp(-t / 0.04) * swell(t, 0.003)),
    ding: at => {
      bell(at, 91, 1, 0.3);
      bell(at + 0.07, 96, 0.9, -0.3);
    },
    tap: at => {
      put(at, 0.12, 0.3, 0.2, t => Math.sin(TAU * (90 * t + 90 * 0.03 * (1 - Math.exp(-t / 0.03)))) * Math.exp(-t / 0.035));
      tick(at, 0.5, 0.2);
    },
    keys: at => {
      for (let key = 0; key < 6; key++) tick(at + key * 0.075 + roll() * 0.03, 0.35 + roll() * 0.25, roll() - 0.5);
    },
    // Air rushing past as one scene wipes over the last. It is loudest at the cut.
    whoosh(at) {
      const noise = hiss(0.5);
      let band = 0, low = 0;
      put(at - 0.28, 0.6, 0.5, 0, t => {
        const near = t - 0.28, center = 500 * 2 ** (3 * Math.exp(-(near * near) / 0.03)), turn = 2 * Math.sin(Math.PI * center / RATE);
        low += turn * band;
        band += turn * (noise() - low - 0.6 * band);
        return band * Math.exp(-(near * near) / 0.018);
      });
    },
    hit(at) {
      kick(at, 1.2);
      put(at, 1.2, 0.3, 0, t => Math.sin(TAU * 55 * t) * Math.exp(-t / 0.35) * swell(t, 0.004));
      [60, 64, 67, 72].forEach((note, i) => pluck(at, note, 1.1, [-0.6, 0.6, -0.2, 0.2][i]!));
      [88, 91, 96].forEach((note, i) => bell(at + 0.125 + i * 0.125, note, 0.8, [-0.4, 0.4, 0][i]!));
    },
  };

  const rests = cues.filter(([, kind]) => kind === "break").map(([at]) => at), resting = (at: number) => rests.some(rest => at >= rest - 1e-6 && at < rest + 4 * BEAT - 1e-6);
  // Before the name, only the wooden notes and a held chord, growing.
  pad(0, [48, 55, 60, 64], from, 1.5);
  bass(0, 36, from - 0.2, 0.8);
  for (let step = 0; step * BEAT / 2 < from - 1e-6; step++) {
    const at = step * BEAT / 2, grow = 0.6 + 0.4 * at / from;
    pluck(at, [60, 64, 67, 72, 67, 64][step % 6]!, 1.1 * grow, step % 2 ? 0.4 : -0.4);
    if (step % 2) hat(at, 0.8 * grow);
  }
  // Then the four chords go round until the name comes back. The last round is arranged to end on the home chord.
  const slots = (until - from) / (2 * BEAT), shift = (4 - slots % 4) % 4;
  if (!Number.isInteger(slots)) throw new Error("A chord lasts two beats. Keep the beats from the name to the close even.");
  // A short tune over every other round: for each chord, notes as [beats into the chord, note].
  const tune = [[[0, 76], [1, 79], [1.5, 76]], [[0, 74], [1.5, 74]], [[0, 72], [1, 76]], [[0, 81], [1, 79]]];
  for (let slot = 0; slot < slots; slot++) {
    const chord = (slot + shift) % 4, at = from + slot * 2 * BEAT, [root, third, fifth] = chords[chord] as [number, number, number], quiet = resting(at), last = slot === slots - 1;
    if (Math.floor((slot + shift) / 4) % 2) for (const [late, note] of tune[chord]!) bell(at + late! * BEAT, note!, 0.55, 0.15);
    pad(at, [root + 12, third + 12, fifth + 12], 2 * BEAT);
    [root + 12, fifth + 12, root + 24, third + 24].forEach((note, i) => pluck(at + i * BEAT / 2, note, i ? 0.8 : 1, i % 2 ? 0.45 : -0.45));
    [fifth + 24, fifth + 12].forEach((note, i) => pluck(at + BEAT / 4 + i * BEAT, note, 0.35, 0));
    for (let eighth = 0; eighth < 4; eighth++) hat(at + eighth * BEAT / 2, eighth % 2 ? 1 : 0.45);
    if (quiet) continue;
    kick(at);
    kick(at + BEAT);
    clap(at + BEAT);
    bass(at, root - 12, 0.3);
    bass(at + 0.75 * BEAT, root - 12, 0.1, 0.7);
    bass(at + BEAT, root - 12, 0.2);
    bass(at + 1.5 * BEAT, last ? root - 10 : root, 0.12, 0.8);
  }
  // Home: the chord is held while the bells run up it.
  pad(until, [48, 55, 60, 64, 67], seconds - until, 1.3);
  bass(until, 36, 1.6, 1.1);
  for (const [at, kind] of cues) if (kind !== "break") noises[kind](at);

  // Presses the loudest moments down gently, brings the whole to just under full, and fades the end.
  let peak = 0;
  for (const side of [left, right]) for (let i = 0; i < length; i++) {
    side[i] = Math.tanh(side[i]! * 0.9) * Math.min(1, (length - i) / (0.5 * RATE));
    peak = Math.max(peak, Math.abs(side[i]!));
  }
  const file = Buffer.alloc(44 + length * 4), loud = 0.84 / peak;
  file.write("RIFF", 0);
  file.writeUInt32LE(36 + length * 4, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(2, 22);
  file.writeUInt32LE(RATE, 24);
  file.writeUInt32LE(RATE * 4, 28);
  file.writeUInt16LE(4, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(length * 4, 40);
  for (let i = 0; i < length; i++) {
    file.writeInt16LE(Math.round(left[i]! * loud * 32767), 44 + i * 4);
    file.writeInt16LE(Math.round(right[i]! * loud * 32767), 46 + i * 4);
  }
  return file;
}
