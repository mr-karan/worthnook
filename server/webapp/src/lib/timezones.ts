// Browsers still list these under the city's old name.
const RENAMED: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata", "Asia/Katmandu": "Asia/Kathmandu", "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh", "Europe/Kiev": "Europe/Kyiv",
};

export const TIMEZONES = [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone").map((zone) => RENAMED[zone] ?? zone)])];

const plain = (text: string) => text.trim().toLowerCase().replaceAll("_", " ");

/** The timezone typed text names, in full or by its city alone. */
export function readTimezone(text: string): string | null {
  const typed = plain(text);
  const exact = TIMEZONES.find((zone) => plain(zone) === typed);
  const byCity = TIMEZONES.filter((zone) => plain(zone.slice(zone.lastIndexOf("/") + 1)) === typed);
  if (exact || byCity.length === 1) return exact ?? byCity[0]!;
  // One the list leaves out, such as US/Pacific.
  if (!text.includes("/")) return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: text.trim() }).format(0) && text.trim();
  } catch {
    return null;
  }
}
