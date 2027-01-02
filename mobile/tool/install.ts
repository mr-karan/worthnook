// Builds the phone app and puts it on a phone that is plugged in.
//   bun tool/install.ts [the phone's name]
// See https://worthnook.app/docs/phone/.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";

const name = process.argv[2];
const app = resolve(import.meta.dir, "..");

function stop(message: string): never {
  console.error("\n" + message + "\nHelp: https://worthnook.app/docs/phone/");
  process.exit(1);
}

if (!Bun.which("flutter")) stop("Install Flutter 3.50.3 first: https://docs.flutter.dev/get-started");

type Device = { id: string; name: string; targetPlatform: string; emulator: boolean };
const listed = await $`flutter devices --machine`.cwd(app).quiet().text();
const found = (JSON.parse(listed.slice(listed.indexOf("["))) as Device[])
  .filter(device => !device.emulator && /^(ios|android)/.test(device.targetPlatform));
// An iPhone's name has a curly apostrophe, and people type a straight one.
const plain = (text: string) => text.replaceAll("’", "'").toLowerCase();
const phones = name ? found.filter(device => device.id === name || plain(device.name) === plain(name)) : found;
const names = found.map(device => "  " + device.name).join("\n");
if (!found.length) stop("No phone found. Plug it in, unlock it, and tap Trust or Allow on its screen.\nAn iPhone also needs Developer Mode, and an Android phone needs USB debugging.");
if (!phones.length) stop(`"${name}" isn't connected. These are:\n${names}`);
if (phones.length > 1) stop(`Choose a phone: just install-phone "${phones[0]!.name}"\n${names}`);
const phone = phones[0]!;
console.log(`Installing Worthnook on ${phone.name}. The first build takes a few minutes.`);

if (phone.targetPlatform.startsWith("ios")) await iphone();
else await android();
console.log(`\nWorthnook is on ${phone.name}.`);

async function iphone() {
  if (!Bun.which("pod")) stop("Install CocoaPods first: https://cocoapods.org");
  // Apple gives each app ID to one account, so every builder needs their own. Keep it, or the phone gets a second app.
  const local = join(app, "ios/Flutter/Local.xcconfig");
  if (!existsSync(local)) {
    const certificate = await $`security find-certificate -c ${"Apple Development"} -p | openssl x509 -noout -subject -nameopt multiline`.nothrow().quiet().text();
    const team = /organizationalUnitName\s*=\s*(\w+)/.exec(certificate)?.[1];
    if (!team) stop("Add your Apple account in Xcode > Settings > Accounts, then choose Manage Certificates and add an Apple Development one.");
    await Bun.write(local, `// Made by just install-phone. Delete it to start again with another Apple account.\nWORTHNOOK_APP_ID = app.worthnook.${team.toLowerCase()}\n`);
  }
  const id = /^WORTHNOOK_APP_ID\s*=\s*(\S+)/m.exec(await Bun.file(local).text())?.[1];
  if (!id) stop("ios/Flutter/Local.xcconfig has no WORTHNOOK_APP_ID. Delete the file and try again.");
  // Naming the phone lets Xcode register a new one with the Apple account.
  // Flutter from Nix is read-only, and so are the files it copies into the build. The next build has to delete them.
  await $`chmod -R u+w build/ios`.cwd(app).quiet().nothrow();
  const built = await $`flutter --device-id ${phone.id} build ios --release`.cwd(app).nothrow();
  if (built.exitCode) stop("The build failed. Its reason is above. If it is about signing, check the Apple account in Xcode > Settings > Accounts.");
  const installed = await $`xcrun devicectl device install app --device ${phone.id} build/ios/iphoneos/Runner.app`.cwd(app).quiet().nothrow();
  if (installed.exitCode) stop(installed.stderr.toString() + "\nThe phone refused the app. Unlock it, keep it plugged in and try again.");
  const opened = await $`xcrun devicectl device process launch --device ${phone.id} ${id}`.quiet().nothrow();
  if (opened.exitCode) console.log("It is installed but could not be opened. Unlock the phone and tap Worthnook.\nIf iOS says the developer isn't trusted, go to Settings > General > VPN & Device Management.");
}

async function android() {
  const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), "Library/Android/sdk"), join(homedir(), "Android/Sdk")]
    .map(path => path && join(path, "platform-tools/adb")).find(path => path && existsSync(path));
  const adb = sdk || Bun.which("adb");
  if (!adb) stop("Install the Android SDK first, or set ANDROID_HOME to where it is.");
  const built = await $`flutter build apk --release`.cwd(app).nothrow();
  if (built.exitCode) stop("The build failed. Its reason is above. It needs Java 21.");
  // flutter install removes the old app first, and the login with it.
  const installed = await $`${adb} -s ${phone.id} install -r build/app/outputs/flutter-apk/app-release.apk`.cwd(app).nothrow();
  if (installed.exitCode) stop("The phone refused the app. If it was built on another computer, remove Worthnook from the phone and try again.");
  await $`${adb} -s ${phone.id} shell monkey -p app.worthnook -c android.intent.category.LAUNCHER 1`.quiet().nothrow();
}
