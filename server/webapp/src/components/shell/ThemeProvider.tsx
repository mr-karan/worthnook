import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { applyLook, drawnLook, loadLook, LOOK_KEY, savedLook, savedShade, saveLook, saveShade, SHADE_KEY, type Look, type Shade } from "@/lib/look";

const DARK = "(prefers-color-scheme: dark)";

interface Appearance {
  look: Look;
  shade: Shade;
  /** The shade on screen, after asking the system when that is the choice. */
  theme: "dark" | "light";
  setLook: (look: Look) => Promise<void>;
  setShade: (shade: Shade) => void;
  toggle: () => void;
}

const ThemeContext = createContext<Appearance | null>(null);

function systemDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(DARK).matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [look, setLookState] = useState(drawnLook);
  // The last one asked for wins, whichever stylesheet arrives first.
  const wanted = useRef(look);
  const [shade, setShadeState] = useState(savedShade);
  const [dark, setDark] = useState(systemDark);
  const theme = shade === "system" ? (dark ? "dark" : "light") : shade;

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(DARK);
    const follow = () => setDark(query.matches);
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);

  // Another tab chose. `key` is null when that tab cleared its storage.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === null || event.key === LOOK_KEY) {
        const next = wanted.current = savedLook();
        loadLook(next).then(() => { if (wanted.current === next) setLookState(next); }, () => {});
      }
      if (event.key === null || event.key === SHADE_KEY) setShadeState(savedShade());
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, []);

  useLayoutEffect(() => applyLook(look, theme === "dark"), [look, theme]);

  // The page keeps its look until the next one is ready to paint.
  const setLook = async (next: Look) => {
    wanted.current = next;
    await loadLook(next);
    if (wanted.current !== next) return;
    setLookState(next);
    saveLook(next);
  };
  const setShade = (next: Shade) => { setShadeState(next); saveShade(next); };
  const toggle = () => setShade(theme === "dark" ? "light" : "dark");

  return <ThemeContext.Provider value={{ look, shade, theme, setLook, setShade, toggle }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme requires ThemeProvider");
  return context;
}
