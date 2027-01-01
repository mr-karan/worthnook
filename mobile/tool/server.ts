// One throwaway Worthnook for a phone to talk to: "sample" has a year of entries, "empty" waits for its first owner.
import { setSystemTime } from "bun:test";

if (process.argv[2] === "sample") {
  // The same day as the site's pictures, so the amounts match.
  setSystemTime(new Date("2026-12-16T06:00:00Z"));
  await import("../../server/scripts/seed-demo.ts");
}
await import("../../server/src/index.ts");
console.log("ready");
