import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

const stories: Record<string, { route: string; seconds?: number; width?: number; height?: number }> = {
  hero: { route: "overview", seconds: 12.8 },
  payday: { route: "budget", seconds: 6.5 },
  "what-if": { route: "budget", seconds: 6.5 },
  bills: { route: "bills", seconds: 5 },
  "cash-flow": { route: "accounts?view=calendar" },
  goals: { route: "goals", seconds: 5 },
  reports: { route: "reports" },
  "phone-log": { route: "overview", seconds: 12 },
  agent: { route: "transactions", seconds: 3.6 },
  household: { route: "settings#household" },
  // An example app, drawn as wide as the page shows it.
  apps: { route: "left-to-spend", width: 966, height: 432 },
};
const phone = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const shots = Object.entries(stories).flatMap(([story, { route, seconds, width = 1280, height = 800 }]) => {
  const desktop = { file: story, story, route, seconds, crop: story !== "hero" && story !== "apps",
    viewport: { width, height, deviceScaleFactor: 2, mobile: false } };
  return story === "phone-log" ? [{ ...desktop, viewport: phone, crop: false }]
    : [desktop, { file: story + "-sm", story, route, seconds: undefined, crop: false, viewport: phone }];
});
// The web app manifest uses these at one image pixel per CSS pixel.
const webapp = "../../server/webapp/public/screenshots/";
const plans = [
  { files: [webapp + "plan-wide.png"], viewport: { width: 1440, height: 960, deviceScaleFactor: 2, mobile: false } },
  { files: [webapp + "plan-narrow.png"], viewport: { width: 375, height: 820, deviceScaleFactor: 2, mobile: true } },
];

const name = process.argv[2];
const selected = shots.filter(shot => !name || [shot.file, shot.story].includes(name));
if (!selected.length && name !== "plan") throw new Error("Choose plan, " + shots.map(shot => shot.file).join(", "));
if (!(await $`browse status`.text()).includes("Extension: connected")) throw new Error("Connect Chrome with browse pair.");
const outputs = await $`nix build --no-link --print-out-paths nixpkgs#ffmpeg-headless`.text();
const ffmpeg = outputs.trim().split("\n").map(path => join(path, "bin/ffmpeg")).find(existsSync);
if (!ffmpeg) throw new Error("ffmpeg missing from ffmpeg-headless");

const media = resolve(import.meta.dir, "../site/media");
const dev = resolve("../data/dev");
mkdirSync(dev, { recursive: true });
mkdirSync(media, { recursive: true });
const tmp = mkdtempSync((existsSync("/private/tmp") ? "/private/tmp" : "/tmp") + "/worthnook-");
const encode = [ffmpeg, "-loglevel", "error", "-y", "-i"];

async function capture(story: string, route: string, theme: string, part: "clip" | "still", viewport: typeof phone) {
  const dir = mkdtempSync(join(dev, "capture-"));
  try {
    const run = Bun.spawn(["bun", join(import.meta.dir, "server.ts"), story, route, theme, tmp, part, JSON.stringify(viewport), "--dev-passwords"], {
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
        WORTHNOOK_DATA_DIR: dir, WORTHNOOK_DB_PATH: join(dir, "capture.db"),
        WORTHNOOK_LOG_LEVEL: "warn", WORTHNOOK_REQUIRE_AUTH: "true", WORTHNOOK_TIMEZONE: "Asia/Kolkata",
      },
      stdout: "inherit", stderr: "inherit",
    });
    if (await run.exited) throw new Error("Capture failed for " + story);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

try {
  for (const { file, story, route, seconds, crop, viewport } of selected) for (const theme of ["light", "dark"]) {
    const base = join(media, file + (theme === "dark" ? "-dark" : ""));
    console.log("Recording", base);
    await capture(story, route, theme, seconds ? "clip" : "still", viewport);
    const frame = crop ? "crop=2048:1600:512:0" : "null";
    if (seconds) {
      const elapsed = Number(await Bun.file(tmp + "/duration").text());
      // A recording opens with frames from before the page settled. Every story waits longer than this before it moves.
      const lead = 0.5;
      // Keep the same pace across machines and dissolve back to the first frame.
      const filter = `${frame},fps=30,trim=start=${lead},setpts=(PTS-STARTPTS)*${seconds / (elapsed - lead)},fps=30,split[all][first];` +
        "[first]trim=end_frame=1,tpad=stop_mode=clone:stop_duration=0.3[start];" +
        `[all][start]xfade=duration=0.3:offset=${seconds - 0.3},scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,` +
        // Without these tags Chrome shows a clip in slightly different greens from its poster.
        "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1";
      await $`${encode} ${tmp}/clip.mkv -filter_complex ${filter} -c:v libx264 -crf 19 -preset medium -an -movflags +faststart ${base}.mp4`;
      rmSync(tmp + "/clip.mkv");
    }
    await $`${encode} ${tmp}/poster.png -vf ${frame} -c:v libwebp -quality 80 ${base}.webp`;
    rmSync(tmp + "/poster.png");
  }
  if (!name || name === "plan") for (const { files, viewport } of plans) {
    console.log("Recording", files.join(", "));
    await capture("plan", "budget", "light", "still", viewport);
    for (const file of files) await $`${encode} ${tmp}/poster.png -vf ${`scale=${viewport.width}:-1:flags=lanczos`} -pix_fmt rgb24 ${resolve(import.meta.dir, file)}`;
    rmSync(tmp + "/poster.png");
  }
} finally {
  rmSync(tmp, { recursive: true });
}
