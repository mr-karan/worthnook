/**
 * The two choices about appearance: the look, and light, dark or the system's own.
 * index.html applies both before first paint; keep its keys and attributes the same as these.
 */
export const LOOKS = ["original", "ledger", "soft", "plain"] as const;

export type Look = (typeof LOOKS)[number];
export type Shade = "light" | "dark" | "system";

export const LOOK_KEY = "worthnook_look";
export const SHADE_KEY = "worthnook_theme";
export const BAR_KEY = "worthnook_bar";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // The live choice still applies when browser storage is unavailable.
  }
}

const known = (name: string | null) => LOOKS.find((look) => look === name) ?? "original";

export const savedLook = () => known(read(LOOK_KEY));
/** What index.html drew: the saved look, or Original if its stylesheet could not be loaded. */
export const drawnLook = () => known(document.documentElement.getAttribute("data-look"));

export function savedShade(): Shade {
  const saved = read(SHADE_KEY);
  return saved === "dark" || saved === "light" ? saved : "system";
}

export function saveLook(look: Look) {
  write(LOOK_KEY, look === "original" ? null : look);
}

export function saveShade(shade: Shade) {
  write(SHADE_KEY, shade === "system" ? null : shade);
}

/** Each look but Original is its own stylesheet, fetched the first time somebody looks at it. */
export function loadLook(look: Look): Promise<void> {
  if (look === "original") return Promise.resolve();
  const found = document.querySelector<HTMLLinkElement>(`link[data-look-sheet="${look}"]`);
  if (found?.sheet) return Promise.resolve();
  const link = found ?? document.createElement("link");
  const loaded = new Promise<void>((resolve, reject) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => { link.remove(); reject(new Error("Could not load that theme. Check your connection and try again.")); }, { once: true });
  });
  if (!found) {
    link.rel = "stylesheet";
    link.dataset.lookSheet = look;
    link.href = `${import.meta.env.BASE_URL}looks/${look}.css`;
    document.head.append(link);
  }
  return loaded;
}

/** Changes the whole page in one frame. `data-switching` holds every transition still while the new styles are worked out. */
export function applyLook(look: Look, dark: boolean) {
  const root = document.documentElement;
  const theme = dark ? "dark" : "light";
  if (root.getAttribute("data-look") !== look || root.getAttribute("data-theme") !== theme) {
    root.setAttribute("data-switching", "");
    root.setAttribute("data-look", look);
    root.setAttribute("data-theme", theme);
    void root.offsetWidth;
    root.removeAttribute("data-switching");
  }
  const bar = getComputedStyle(root).getPropertyValue("--browser-bar").trim();
  if (!bar) return;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = bar;
  write(BAR_KEY, bar);
}
