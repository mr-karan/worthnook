import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

const stories = {
  hero: { route: "overview", seconds: 12.8 },
  payday: { route: "budget", seconds: 6.5 },
  "what-if": { route: "budget", seconds: 9 },
  bills: { route: "bills", seconds: 5 },
  "cash-flow": { route: "accounts?view=calendar", seconds: 0 },
  goals: { route: "goals", seconds: 5 },
  reports: { route: "reports", seconds: 0 },
  "phone-log": { route: "overview", seconds: 12 },
  agent: { route: "transactions", seconds: 3.6 },
  household: { route: "settings#household", seconds: 0 },
};

const name = process.argv[2];
const selected = Object.entries(stories).filter(([key]) => !name || name === key);
if (!selected.length) throw new Error("Choose " + Object.keys(stories).join(", "));
if (!(await $`browse status`.text()).includes("Extension: connected")) throw new Error("Connect Chrome with browse pair.");
const outputs = await $`nix build --no-link --print-out-paths nixpkgs#ffmpeg-headless`.text();
const ffmpeg = outputs.trim().split("\n").map(path => join(path, "bin/ffmpeg")).find(existsSync);
if (!ffmpeg) throw new Error("ffmpeg missing from ffmpeg-headless");

const media = resolve(import.meta.dir, "../site/media");
const dev = resolve("../data/dev");
mkdirSync(dev, { recursive: true });
mkdirSync(media, { recursive: true });
const tmp = mkdtempSync("/private/tmp/worthnook-");
try {
  for (const [key, { route, seconds }] of selected) for (const theme of ["light", "dark"]) {
    const file = key + (theme === "dark" ? "-dark" : "");
    console.log("Recording", file);
    const dir = mkdtempSync(join(dev, "capture-"));
    try {
      const capture = Bun.spawn(["bun", join(import.meta.dir, "server.ts"), key, route, theme, tmp, seconds ? "clip" : "still", "--dev-passwords"], {
        env: {
          PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
          WORTHNOOK_DATA_DIR: dir, WORTHNOOK_DB_PATH: join(dir, "capture.db"),
          WORTHNOOK_LOG_LEVEL: "warn", WORTHNOOK_REQUIRE_AUTH: "true", WORTHNOOK_TIMEZONE: "Asia/Kolkata",
        },
        stdout: "inherit", stderr: "inherit",
      });
      if (await capture.exited) throw new Error("Capture failed for " + file);
    } finally {
      rmSync(dir, { recursive: true });
    }
    const crop = ["hero", "phone-log"].includes(key) ? "null" : "crop=2048:1600:512:0";
    const base = join(media, file);
    const encode = [ffmpeg, "-loglevel", "error", "-y", "-i"];
    if (seconds) {
      const elapsed = Number(await Bun.file(tmp + "/duration").text());
      // Keep the same pace across machines and dissolve back to the first frame.
      const filter = `${crop},setpts=(PTS-STARTPTS)*${seconds / elapsed},fps=30,split[all][first];` +
        "[first]trim=end_frame=1,tpad=stop_mode=clone:stop_duration=0.3[start];" +
        `[all][start]xfade=duration=0.3:offset=${seconds - 0.3},format=yuv420p`;
      await $`${encode} ${tmp}/clip.mkv -filter_complex ${filter} -c:v libx264 -crf 19 -preset medium -an -movflags +faststart ${base}.mp4`;
      rmSync(tmp + "/clip.mkv");
    }
    await $`${encode} ${tmp}/poster.png -vf ${crop} -c:v libwebp -quality 80 ${base}.webp`;
    rmSync(tmp + "/poster.png");
  }
} finally {
  rmSync(tmp, { recursive: true });
}
