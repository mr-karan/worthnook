import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { audioDurationSeconds } from "../ai/transcribe.ts";
import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

interface ProviderCall { authorization: string | null; form: Awaited<ReturnType<Request["formData"]>> }

const calls: ProviderCall[] = [];
let reply: () => Response = () => Response.json({ text: " chai twenty rupees cash " });
let provider: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  provider = Bun.serve({
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/audio/transcriptions") return new Response("no route", { status: 404 });
      calls.push({ authorization: request.headers.get("authorization"), form: await request.formData() });
      return reply();
    },
  });
});
afterAll(() => provider.stop(true));
afterEach(() => {
  calls.length = 0;
  reply = () => Response.json({ text: " chai twenty rupees cash " });
  vi.restoreAllMocks();
});

function makeApp(options: { model?: string; transcribe?: boolean; ai?: boolean } = {}) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values({ id: "cash", name: "Cash", kind: "cash" }).run();
  db.insert(schema.transactions).values([
    ...Array.from({ length: 9 }, (_, i) => ({ id: `chai-${i}`, accountId: "cash", amountCents: -20_00, date: "2026-09-01", payeeName: "Chaayos" })),
    { id: "rare", accountId: "cash", amountCents: -1_00, date: "2026-09-01", payeeName: "Rarely <Used>\nShop" },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Everyday", sortOrder: 0 }).run();
  db.insert(schema.categories).values([
    { id: "c-food", name: "Eating Out", groupId: "g1" },
    { id: "c-hidden", name: "Old Hidden", groupId: "g1", hidden: true },
    { id: "c-dup", name: "chaayos", groupId: "g1" },
  ]).run();
  const config = {
    ai: { enabled: options.ai ?? true },
    transcribe: options.transcribe === false ? null : {
      baseUrl: `http://127.0.0.1:${provider.port}/v1/`,
      model: options.model ?? "gpt-transcribe",
      apiKey: "transcribe-test-key",
    },
    modelTimeoutMs: 5_000,
    defaultCurrency: "INR",
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return createApp({ db, config });
}

function wav(seconds: number, sampleRate = 16_000): Uint8Array {
  const dataSize = Math.round(seconds * sampleRate) * 2;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);
  const put = (at: number, text: string) => [...text].forEach((ch, i) => { bytes[at + i] = ch.charCodeAt(0); });
  put(0, "RIFF"); view.setUint32(4, 36 + dataSize, true); put(8, "WAVE");
  put(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  put(36, "data"); view.setUint32(40, dataSize, true);
  return bytes;
}

const box = (type: string, ...payloads: Uint8Array[]) => {
  const payload = concat(payloads);
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  [...type].forEach((ch, i) => { out[4 + i] = ch.charCodeAt(0); });
  out.set(payload, 8);
  return out;
};

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** A movie or media header: version, then timescale and duration. `size` is
 *  the payload length: 100 for a v0 mvhd, 24 for a v0 mdhd. */
function header(version: 0 | 1, timescale: number, ticks: number, size = version === 1 ? 112 : 100): Uint8Array {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes[0] = version;
  if (version === 1) {
    view.setUint32(20, timescale);
    view.setBigUint64(24, BigInt(ticks));
  } else {
    view.setUint32(12, timescale);
    view.setUint32(16, ticks);
  }
  return bytes;
}

/** ftyp, an mdat, then moov last, the order AVAudioRecorder writes. The
 *  track's sample table carries `seconds`; the movie header may claim less. */
function m4a(seconds: number, options: { version?: 0 | 1; claimedSeconds?: number; fragmented?: boolean } = {}): Uint8Array {
  const timescale = 44_100;
  const version = options.version ?? 0;
  const frames = Math.round((seconds * timescale) / 1024);
  const stts = new Uint8Array(16);
  const sttsView = new DataView(stts.buffer);
  sttsView.setUint32(4, 1);
  sttsView.setUint32(8, frames);
  sttsView.setUint32(12, 1024);
  const trak = box("trak", box("mdia", box("mdhd", header(version, timescale, frames * 1024, version === 1 ? 36 : 24)), box("minf", box("stbl", box("stts", stts)))));
  const mvhd = box("mvhd", header(version, timescale, Math.round((options.claimedSeconds ?? seconds) * timescale)));
  const moov = box("moov", mvhd, trak, ...(options.fragmented ? [box("mvex")] : []));
  return concat([box("ftyp", new TextEncoder().encode("M4A \0\0\0\0M4A ")), box("mdat", new Uint8Array(512)), moov]);
}

const post = (app: ReturnType<typeof createApp>, body: unknown) => app.request("/api/v1/ai/transcribe", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

test("container durations come from the header, not the byte count", () => {
  expect(audioDurationSeconds(wav(2.5), "wav")).toBeCloseTo(2.5);
  expect(audioDurationSeconds(m4a(7.25), "m4a")).toBeCloseTo(7.25, 1);
  expect(audioDurationSeconds(m4a(90, { version: 1 }), "m4a")).toBeCloseTo(90, 1);
  expect(audioDurationSeconds(wav(1), "m4a")).toBeNull();
  expect(audioDurationSeconds(m4a(1), "wav")).toBeNull();
});

test("an m4a written by Apple's audio encoder reads its length from the sample table", async () => {
  // Rendered by macOS `say` through AudioToolbox, the encoder behind AVAudioRecorder.
  const recorded = new Uint8Array(await Bun.file(new URL("../ai/voice_notes/chai.m4a", import.meta.url)).arrayBuffer());
  expect(audioDurationSeconds(recorded, "m4a")).toBeGreaterThan(0.5);
  expect(audioDurationSeconds(recorded, "m4a")).toBeLessThan(3);
});

test("a header that understates the recording does not get past the limit", () => {
  // The movie header claims 5 s; the samples play for 61 s.
  expect(audioDurationSeconds(m4a(61, { claimedSeconds: 5 }), "m4a")).toBeCloseTo(61, 0);
  expect(audioDurationSeconds(m4a(5, { fragmented: true }), "m4a")).toBeNull();
  const fastByteRate = wav(61);
  new DataView(fastByteRate.buffer).setUint32(28, 16_000 * 2 * 10, true);
  expect(audioDurationSeconds(fastByteRate, "wav")).toBeNull();
  expect(audioDurationSeconds(wav(1).subarray(0, 28), "wav")).toBeNull();
});

test("an m4a note reaches the provider once with the household vocabulary and returns the transcript", async () => {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line); });
  const app = makeApp();
  const audio = m4a(3);
  const res = await post(app, { audioBase64: encode(audio), format: "m4a" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ transcript: "chai twenty rupees cash" });

  expect(calls).toHaveLength(1);
  const [call] = calls;
  expect(call!.authorization).toBe("Bearer transcribe-test-key");
  expect(call!.form.get("model")).toBe("gpt-transcribe");
  const file = call!.form.get("file") as File;
  expect(file.name).toBe("note.m4a");
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(audio);
  // Most-used payee first, unsafe characters folded, hidden categories and
  // case-insensitive repeats left out.
  expect(call!.form.getAll("keywords[]")).toEqual(["Chaayos", "Rarely Used Shop", "Eating Out"]);
  expect(String(call!.form.get("prompt"))).toMatch(/Indian English/);

  const aiLines = lines.filter((line) => line.includes('"ai_call"'));
  expect(aiLines).toHaveLength(1);
  const aiLine = JSON.parse(aiLines[0]!);
  expect(aiLine).toMatchObject({ route: "transcribe", outcome: "ok", status: 200, audioBytes: audio.length });
  expect(aiLine.audioMs).toBeGreaterThan(2900);
  expect(aiLine.audioMs).toBeLessThan(3100);
  expect(lines.join("\n")).not.toMatch(/chai twenty|Chaayos/i);
});

test("a model without keyword support gets the vocabulary inside its prompt", async () => {
  const res = await post(makeApp({ model: "gpt-4o-mini-transcribe" }), { audioBase64: encode(wav(1)), format: "wav" });
  expect(res.status).toBe(200);
  const form = calls[0]!.form;
  expect(form.getAll("keywords[]")).toEqual([]);
  expect(String(form.get("prompt"))).toMatch(/Names: Chaayos, Rarely Used Shop, Eating Out$/);
  expect((form.get("file") as File).name).toBe("note.wav");
});

test("bounds are checked before the provider is called", async () => {
  const app = makeApp();
  const tooLong = await post(app, { audioBase64: encode(m4a(61, { claimedSeconds: 5 })), format: "m4a" });
  expect(tooLong.status).toBe(422);
  expect(await tooLong.json()).toMatchObject({ code: "audio_too_long" });

  const unreadable = await post(app, { audioBase64: encode(wav(1).subarray(0, 28)), format: "wav" });
  expect(unreadable.status).toBe(400);
  expect(await unreadable.json()).toMatchObject({ code: "audio_unreadable" });

  const tooLarge = await post(app, { audioBase64: encode(wav(70, 32_000)), format: "wav" });
  expect(tooLarge.status).toBe(413);
  expect(await tooLarge.json()).toMatchObject({ code: "audio_too_large" });

  const unknownKey = await post(app, { audioBase64: encode(wav(1)), format: "wav", language: "hi" });
  expect(unknownKey.status).toBe(400);
  expect(await unknownKey.json()).toMatchObject({ code: "validation_failed" });

  const otherFormat = await post(app, { audioBase64: encode(wav(1)), format: "mp3" });
  expect(otherFormat.status).toBe(400);

  expect(calls).toHaveLength(0);
});

test("voice notes are off without a transcription key, and the household says so", async () => {
  const off = makeApp({ transcribe: false });
  const res = await post(off, { audioBase64: encode(wav(1)), format: "wav" });
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ code: "transcription_unavailable", error: "Voice notes are not configured on this server." });
  expect(await (await off.request("/api/v1/users")).json()).toMatchObject({ voiceEnabled: false });
  expect(await (await makeApp().request("/api/v1/users")).json()).toMatchObject({ voiceEnabled: true });
  // The transcript is only useful to the parser, so no model means no voice.
  expect(await (await makeApp({ ai: false }).request("/api/v1/users")).json()).toMatchObject({ voiceEnabled: false });
  expect(calls).toHaveLength(0);
});

test("a provider refusal is a 502 that names the status and repeats none of the provider's words", async () => {
  const lines: string[] = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((line: string) => { lines.push(line); });
  }
  const echoed = "you said chai twenty rupees cash";
  for (const status of [429, 500]) {
    reply = () => new Response(JSON.stringify({ error: { message: echoed } }), { status });
    const res = await post(makeApp(), { audioBase64: encode(wav(1)), format: "wav" });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toMatchObject({ code: "model_provider_error", providerStatus: status });
    expect(JSON.stringify(body)).not.toContain(echoed);
  }
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.join("\n")).not.toContain(echoed);
});
