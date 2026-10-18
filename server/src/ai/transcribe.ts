import { eq } from "drizzle-orm";
import { z } from "zod";

import type { AppConfig, TranscribeConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import { categories } from "../db/schema.ts";
import { payeeNames as householdPayees } from "../transactions/payees.ts";
import { DomainError } from "../errors.ts";
import { LlmHttpError } from "../llm/client.ts";
import { observedCall } from "../llm/observed.ts";

// The transcript is parser input a person can correct, never a ledger write.

const AUDIO_FORMATS = ["m4a", "wav"] as const;
type AudioFormat = (typeof AUDIO_FORMATS)[number];

const MAX_AUDIO_SECONDS = 60;
/** 60 s of 16 kHz 16-bit mono WAV is 1.9 MB; AAC is a tenth of that. */
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

export const transcribeRequest = z.strictObject({
  audioBase64: z.string().min(1).max(MAX_AUDIO_BYTES * 2)
    .describe("The recording, base64. At most 4 MiB decoded and 60 seconds long."),
  format: z.enum(AUDIO_FORMATS).describe("m4a (AAC in an MPEG-4 container) or wav (RIFF PCM)."),
});
type TranscribeRequest = z.infer<typeof transcribeRequest>;

export const transcribeResponse = z.strictObject({
  transcript: z.string().describe("What the person said. Empty when no speech was heard. Untrusted text for the Quick Entry parser."),
});

const MIME: Record<AudioFormat, string> = { m4a: "audio/mp4", wav: "audio/wav" };

export function audioDurationSeconds(bytes: Uint8Array, format: AudioFormat): number | null {
  return format === "wav" ? wavDuration(bytes) : mp4Duration(bytes);
}

const WAV_FIXED_FRAME_FORMATS = new Set([1, 3, 0xfffe]);

function wavDuration(bytes: Uint8Array): number | null {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let byteRate = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = ascii(bytes, at, 4);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > bytes.length) return null;
      const format = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const sampleRate = view.getUint32(body + 4, true);
      const blockAlign = view.getUint16(body + 12, true);
      const bits = view.getUint16(body + 14, true);
      // The decoder plays frames at sampleRate, so byteRate must follow from
      // the frame layout; a header that disagrees could claim a short duration.
      if (!WAV_FIXED_FRAME_FORMATS.has(format) || channels === 0 || bits === 0 || bits % 8 !== 0
        || blockAlign !== channels * (bits / 8) || sampleRate < 8_000 || sampleRate > 192_000
        || view.getUint32(body + 8, true) !== sampleRate * blockAlign) return null;
      byteRate = sampleRate * blockAlign;
    }
    if (id === "data") {
      if (byteRate === 0) return null;
      // A streaming writer may leave the size at its 0xFFFFFFFF placeholder.
      return Math.min(size, bytes.length - body) / byteRate;
    }
    at = body + size + (size % 2);
  }
  return null;
}

/** The longest track's sample time. The movie header's own duration is not
 *  trusted, and a fragmented file is refused because its samples live outside
 *  `moov`. This stops an ordinary long recording; a hand-forged sample table
 *  can still understate one, and then MAX_AUDIO_BYTES and the AI rate limit
 *  bound the cost. */
function mp4Duration(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const moov = childBoxes(bytes, view, 0, bytes.length).find((box) => box.type === "moov");
  if (!moov) return null;
  const moovChildren = childBoxes(bytes, view, moov.start, moov.end);
  if (moovChildren.some((box) => box.type === "mvex")) return null;
  let longest = 0;
  for (const trak of moovChildren.filter((box) => box.type === "trak")) {
    const mdia = child(bytes, view, trak, "mdia");
    const mdhd = mdia && child(bytes, view, mdia, "mdhd");
    const stts = mdia && descend(bytes, view, mdia, ["minf", "stbl", "stts"]);
    if (!mdhd || !stts || stts.end - stts.start < 8) return null;
    const timescaleAt = mdhd.start + (bytes[mdhd.start] === 1 ? 20 : 12);
    if (timescaleAt + 4 > mdhd.end) return null;
    const timescale = view.getUint32(timescaleAt);
    const entries = view.getUint32(stts.start + 4);
    if (timescale === 0 || stts.start + 8 + entries * 8 > stts.end) return null;
    let ticks = 0;
    for (let i = 0; i < entries; i++) {
      const at = stts.start + 8 + i * 8;
      ticks += view.getUint32(at) * view.getUint32(at + 4);
    }
    longest = Math.max(longest, ticks / timescale);
  }
  return longest > 0 ? longest : null;
}

interface Box { type: string; start: number; end: number }

function childBoxes(bytes: Uint8Array, view: DataView, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  for (let at = from; at + 8 <= to;) {
    let size = view.getUint32(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) break;
    boxes.push({ type: ascii(bytes, at + 4, 4), start: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

function child(bytes: Uint8Array, view: DataView, parent: Box, type: string): Box | undefined {
  return childBoxes(bytes, view, parent.start, parent.end).find((box) => box.type === type);
}

function descend(bytes: Uint8Array, view: DataView, parent: Box, path: string[]): Box | undefined {
  let box: Box | undefined = parent;
  for (const type of path) box = box && child(bytes, view, box, type);
  return box;
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

function readRecording(request: TranscribeRequest): { bytes: Uint8Array; seconds: number } {
  const bytes: Uint8Array = Buffer.from(request.audioBase64, "base64");
  if (bytes.length > MAX_AUDIO_BYTES) {
    throw new DomainError(`The recording is larger than ${MAX_AUDIO_BYTES / 1024 / 1024} MiB.`, 413, "audio_too_large");
  }
  const seconds = audioDurationSeconds(bytes, request.format);
  if (seconds === null) {
    throw new DomainError(`The recording is not a readable ${request.format} file.`, 400, "audio_unreadable");
  }
  if (seconds > MAX_AUDIO_SECONDS) {
    throw new DomainError(`The recording is longer than ${MAX_AUDIO_SECONDS} seconds.`, 422, "audio_too_long");
  }
  return { bytes, seconds };
}

const MAX_PAYEE_TERMS = 60;
const MAX_TERM_LENGTH = 60;

function householdVocabulary(db: Db): string[] {
  const payeeNames = householdPayees(db, { limit: MAX_PAYEE_TERMS }).map((row) => row.name);
  const categoryNames = db.select({ name: categories.name }).from(categories)
    .where(eq(categories.hidden, false)).orderBy(categories.sortOrder).all().map((row) => row.name);
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of [...payeeNames, ...categoryNames]) {
    // The provider refuses the whole request for a keyword with these characters.
    const term = raw.replace(/[<>\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TERM_LENGTH);
    const key = term.toLowerCase();
    if (term.length < 2 || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

const CONTEXT = "One short spoken note about a household expense, income or transfer, in Indian English that may include Hindi words. Amounts are usually in rupees. Write numbers as digits and the text in Latin script.";
const MAX_PROMPT_LENGTH = 1000;

/** `gpt-transcribe` takes terms as `keywords[]`; older models only read the prompt. */
function transcriptionForm(config: TranscribeConfig, bytes: Uint8Array, format: AudioFormat, vocabulary: string[]): FormData {
  const form = new FormData();
  form.set("model", config.model);
  form.set("file", new Blob([bytes], { type: MIME[format] }), `note.${format}`);
  form.set("response_format", "json");
  if (/^gpt-transcribe/.test(config.model)) {
    form.set("prompt", CONTEXT);
    for (const term of vocabulary) form.append("keywords[]", term);
  } else {
    let prompt = CONTEXT;
    for (const term of vocabulary) {
      const next = `${prompt}${prompt === CONTEXT ? " Names: " : ", "}${term}`;
      if (next.length > MAX_PROMPT_LENGTH) break;
      prompt = next;
    }
    form.set("prompt", prompt);
  }
  return form;
}

const providerResponse = z.object({ text: z.string() });

export async function transcribe(config: AppConfig, db: Db, request: TranscribeRequest): Promise<string> {
  const settings = config.transcribe;
  if (!settings) {
    throw new DomainError("Voice notes are not configured on this server.", 503, "transcription_unavailable");
  }
  const { bytes, seconds } = readRecording(request);
  const form = transcriptionForm(settings, bytes, request.format, householdVocabulary(db));
  // Never the audio or the transcript: model, size, timing and outcome only.
  return observedCall({
    event: "ai_call",
    name: "Transcription",
    timeoutMs: config.modelTimeoutMs,
    fields: { route: "transcribe", model: settings.model, audioBytes: bytes.length, audioMs: Math.round(seconds * 1000) },
    send: (signal) => fetch(`${settings.baseUrl.replace(/\/$/, "")}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${settings.apiKey}`, accept: "application/json" },
      body: form,
      signal,
    }),
    httpError: async (response) => {
      // The provider's body may quote the request, so neither the log nor the client sees it.
      await response.body?.cancel();
      return new LlmHttpError(response.status, `Transcription provider returned ${response.status}.`);
    },
    read: async (response) => {
      const parsed = providerResponse.safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new Error("The transcription provider returned no text field.");
      return parsed.data.text.trim();
    },
  });
}
