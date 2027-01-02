// Runs the app on an iPhone simulator against two throwaway servers, and keeps the pictures and clips it makes.
//   bun tool/phone.ts test            sign in, log, plan, pay, and set up an empty server
//   bun tool/phone.ts edit            plan, targets, spending and bills, and a question if WORTHNOOK_MODEL_API_KEY is set
//   bun tool/phone.ts places          scan receipts and see the spending on a map
//   bun tool/phone.ts film [dark]     the recordings for the site and the launch video
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { DEV_PASSWORD, DEV_USERNAME } from "../../server/scripts/dev-login.ts";

const [what, look = "light"] = process.argv.slice(2);
const target = { test: "app_test.dart", edit: "edit_test.dart", places: "places_test.dart", film: "film_test.dart" }[what ?? ""];
if (!target) throw new Error("Choose test, edit, places or film");

type Device = { udid: string; name: string; state: string };
const { devices } = (await $`xcrun simctl list devices booted --json`.json()) as { devices: Record<string, Device[]> };
const wanted = process.env.SIMULATOR;
const phone = Object.values(devices).flat().find(device => !wanted || [device.udid, device.name].includes(wanted));
if (!phone) throw new Error("Start an iPhone simulator first: xcrun simctl boot 'iPhone 17 Pro' && open -a Simulator");

// Emptied first, so what is there always comes from this run.
const out = resolve(import.meta.dir, "../build/phone", what === "film" ? look : what!);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// The sample ledger refuses to be written anywhere but a temporary folder.
const dir = mkdtempSync(join(tmpdir(), "worthnook-phone-"));

async function serve(kind: string, port: number) {
  const child = Bun.spawn(["bun", join(import.meta.dir, "server.ts"), kind, "--dev-passwords"], {
    cwd: resolve(import.meta.dir, "../../server"),
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      WORTHNOOK_DATA_DIR: join(dir, kind), WORTHNOOK_DB_PATH: join(dir, kind, "worthnook.db"),
      WORTHNOOK_LOG_LEVEL: "warn", WORTHNOOK_REQUIRE_AUTH: "true", WORTHNOOK_TIMEZONE: "Asia/Kolkata", WORTHNOOK_DEFAULT_CURRENCY: "INR",
      WORTHNOOK_HOST: "127.0.0.1", WORTHNOOK_PORT: String(port), WORTHNOOK_BACKUP_INTERVAL_HOURS: "0",
      // Only the ask test needs a model, and the sample ledger is all it reads.
      ...process.env.WORTHNOOK_MODEL_API_KEY && { WORTHNOOK_MODEL_API_KEY: process.env.WORTHNOOK_MODEL_API_KEY },
    },
    stdout: "pipe", stderr: "inherit",
  });
  for await (const chunk of child.stdout) if (new TextDecoder().decode(chunk).includes("ready")) return child;
  throw new Error(`The ${kind} server did not start`);
}

// Somebody who installed the app on their own phone has their own app ID. See install.ts.
const local = Bun.file(resolve(import.meta.dir, "../ios/Flutter/Local.xcconfig"));
const appId = (await local.exists() && /^WORTHNOOK_APP_ID\s*=\s*(\S+)/m.exec(await local.text())?.[1]) || "app.worthnook";

const running: Bun.Subprocess[] = [];
let clip: Bun.Subprocess | undefined;
function stop() {
  clip?.kill("SIGINT");
  for (const child of running) child.kill();
  rmSync(dir, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stop(); process.exit(1); });
try {
  for (const kind of ["sample", "empty"]) mkdirSync(join(dir, kind));
  running.push(...await Promise.all([serve("sample", 18991), serve("empty", 18992)]));
  await $`xcrun simctl status_bar ${phone.udid} override --time 9:41 --batteryState discharging --batteryLevel 100 --cellularBars 4 --wifiBars 3`;
  await $`xcrun simctl ui ${phone.udid} appearance ${look}`;
  // Across the road from the sample ledger's Truffles.
  await $`xcrun simctl location ${phone.udid} set 12.93340,77.61440`;

  const defines = { SERVER: "http://127.0.0.1:18991", FRESH: "http://127.0.0.1:18992", USERNAME: DEV_USERNAME, PASSWORD: DEV_PASSWORD, RECEIPTS: resolve(import.meta.dir, "../integration_test/receipts") };
  const run = Bun.spawn(["flutter", "test", `integration_test/${target}`, "-d", phone.udid,
    ...Object.entries(defines).map(([name, value]) => `--dart-define=${name}=${value}`)], { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "inherit" });
  running.push(run);
  let rest = "";
  for await (const chunk of run.stdout) {
    const lines = (rest + new TextDecoder().decode(chunk)).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      const [, order, name] = line.match(/\b(SHOT|FILM|CUT|ALLOW)\b ?(\S*)/) ?? [];
      if (order === "SHOT") await $`xcrun simctl io ${phone.udid} screenshot ${join(out, name + ".png")}`.quiet();
      // The answer is forgotten when a test run removes the app, so it is given while the app runs.
      else if (order === "ALLOW") await $`xcrun simctl privacy ${phone.udid} grant ${name} ${appId}`;
      else if (order === "FILM") clip = Bun.spawn(["xcrun", "simctl", "io", phone.udid, "recordVideo", "--codec=h264", "--force", join(out, name + ".mov")], { stderr: "ignore" });
      else if (order === "CUT") { clip?.kill("SIGINT"); await clip?.exited; clip = undefined; }
      else console.log(line);
    }
  }
  process.exitCode = await run.exited;
  console.log("Pictures and clips are in", out);
} finally {
  stop();
  // A recorder with nothing new on screen can ignore the polite signal.
  if (clip) { await Promise.race([clip.exited, Bun.sleep(3000)]); clip.kill("SIGKILL"); }
}
