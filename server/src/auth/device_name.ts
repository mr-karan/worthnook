/** What a person would call the browser that sent this header, such as "Firefox on Windows". */
export function deviceName(userAgent: string | null): string {
  const first = (names: [RegExp, string][]) => names.find(([pattern]) => pattern.test(userAgent ?? ""))?.[1];
  // Most browsers also name the ones they imitate, so the order matters.
  const browser = first([
    [/Edg(e|A|iOS)?\//, "Edge"], [/OPR\/|Opera/, "Opera"], [/SamsungBrowser\//, "Samsung Internet"], [/Firefox\/|FxiOS\//, "Firefox"],
    [/Chrome\/|CriOS\/|Chromium\//, "Chrome"], [/Safari\//, "Safari"],
  ]);
  const system = first([
    [/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/CrOS/, "Chromebook"], [/Windows/, "Windows"], [/Macintosh/, "Mac"], [/Linux/, "Linux"],
  ]);
  return browser && system ? `${browser} on ${system}` : browser ?? system ?? "Unknown device";
}
