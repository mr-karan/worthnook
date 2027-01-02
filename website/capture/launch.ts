// Records the clips and pictures the launch film is cut from. See ../launch/README.md.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

// A clip lists the moments its story marks, in order. A story without marks only takes pictures.
// Parts named log, tag, total and report are the agent's requests over MCP (tripAgent in agent.ts). The rest are the page's, in launch.js.
const stories: Record<string, { route: string; height?: number; marks?: string[]; before?: string[]; parts?: string[] }> = {
  plan: { route: "budget", marks: ["tap", "sheet", "apply", "done"] },
  log: { route: "overview", marks: ["tap", "amount", "remembered", "save", "saved"] },
  "what-if": { route: "overview", marks: ["tap", "price", "answer"] },
  tag: { route: "transactions", height: 1100, marks: ["asked", "tagged"], parts: ["clip", "tag", "tagged"] },
  add: { route: "transactions", height: 1100, marks: ["asked", "logged"], before: ["tag"], parts: ["clip", "log", "logged"] },
  trip: { route: "reports?view=saved", height: 1100, marks: ["asked", "saved", "tap", "report"], before: ["tag", "log"], parts: ["clip", "total", "report", "saved"] },
  undo: { route: "history", height: 1100, marks: ["tap", "undone"], before: ["tag", "log", "total", "report"] },
  bills: { route: "bills", marks: ["tap", "paid"] },
  goals: { route: "goals", marks: ["tap", "sooner"] },
  looks: { route: "overview" },
  import: { route: "import" },
};

const only = process.argv[2];
if (only && !stories[only]) throw new Error("Choose " + Object.keys(stories).join(", "));
if (!(await $`browse status`.text()).includes("Extension: connected")) throw new Error("Connect Chrome with browse pair.");
const outputs = await $`nix build --no-link --print-out-paths nixpkgs#ffmpeg-headless`.text();
const ffmpeg = outputs.trim().split("\n").map(path => join(path, "bin/ffmpeg")).find(existsSync);
if (!ffmpeg) throw new Error("ffmpeg missing from ffmpeg-headless");

const dev = resolve("../data/dev"), out = join(dev, "launch");
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync((existsSync("/private/tmp") ? "/private/tmp" : "/tmp") + "/worthnook-");
const FPS = 30;
// A recording opens with frames from before the page settled. Every story waits longer than this before it moves.
const lead = 0.5;

try {
  for (const [name, { route, height = 844, marks, before = [], parts = ["clip"] }] of Object.entries(stories)) {
    if (only && name !== only) continue;
    console.log("Recording", name);
    const viewport = JSON.stringify({ width: 390, height, deviceScaleFactor: 2, mobile: true });
    const film = JSON.stringify({ before: marks ? [...before, "ready"] : before, parts });
    const dir = mkdtempSync(join(dev, "capture-"));
    try {
      const run = Bun.spawn(["bun", join(import.meta.dir, "server.ts"), name, route, "light", tmp, marks ? "clip" : "still", viewport, film, "--dev-passwords"], {
        env: {
          PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
          WORTHNOOK_DATA_DIR: dir, WORTHNOOK_DB_PATH: join(dir, "capture.db"),
          WORTHNOOK_LOG_LEVEL: "warn", WORTHNOOK_REQUIRE_AUTH: "true", WORTHNOOK_TIMEZONE: "Asia/Kolkata",
        },
        stdout: "inherit", stderr: "inherit",
      });
      if (await run.exited) throw new Error("Recording failed for " + name);
    } finally {
      rmSync(dir, { recursive: true });
    }
    for (const picture of readdirSync(tmp).filter(file => file.endsWith(".png"))) renameSync(join(tmp, picture), join(out, picture));
    if (!marks) continue;

    // The story's square sits at the top left (mark in page.js). Read its color in every frame, then paint it out of the clip.
    const filter = `[0]fps=${FPS},trim=start=${lead},setpts=PTS-STARTPTS,split[show][read];` +
      "[show]delogo=x=2:y=2:w=20:h=20,scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv444p," +
      "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1[clip];" +
      "[read]crop=8:8:8:8,scale=1:1:flags=area,format=rgb24[square]";
    await $`${ffmpeg} -loglevel error -y -i ${tmp}/clip.mkv -filter_complex ${filter} -map [clip] -c:v libx264 -crf 10 -preset fast -an ${out}/${name}.mp4 -map [square] -f rawvideo ${tmp}/square.rgb`;
    const square = new Uint8Array(await Bun.file(tmp + "/square.rgb").arrayBuffer());
    // The color counts the moments so far in three bits, so two in one frame are both found.
    const count = (frame: number) => [0, 1, 2].reduce((bits, channel) => bits * 2 + Number(square[frame * 3 + channel]! > 128), 0);
    const frames = square.length / 3, moments: number[] = [];
    for (let frame = 1; frame < frames; frame++) {
      for (let passed = (count(frame) - count(frame - 1) + 8) % 8; passed > 0; passed--) moments.push(frame / FPS);
    }
    if (moments.length !== marks.length) throw new Error(`${name} should mark ${marks.join(", ")} but the clip has ${moments.length} marks`);
    const agent = existsSync(tmp + "/agent.json") ? await Bun.file(tmp + "/agent.json").json() : undefined;
    await Bun.write(join(out, name + ".json"), JSON.stringify({
      seconds: frames / FPS, marks: Object.fromEntries(marks.map((mark, i) => [mark, moments[i]])), agent,
    }, null, 2) + "\n");
    for (const file of ["clip.mkv", "square.rgb", "duration", "agent.json"]) rmSync(join(tmp, file), { force: true });
  }
  console.log("Clips are in", out);
} finally {
  rmSync(tmp, { recursive: true });
}
