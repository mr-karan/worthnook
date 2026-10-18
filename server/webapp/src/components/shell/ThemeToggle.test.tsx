/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ThemeToggle } from "./ThemeToggle";
import { ThemeProvider } from "./ThemeProvider";

const store = new Map<string, string>();
let osDark = false;
let media: EventTarget;

beforeEach(() => {
  store.clear();
  osDark = false;
  media = new EventTarget();
  Object.defineProperty(media, "matches", { get: () => osDark });
  vi.stubGlobal("localStorage", {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => { store.delete(key); },
    setItem: (key: string, value: string) => { store.set(key, value); },
  } satisfies Storage);
  vi.stubGlobal("matchMedia", (query: string) => Object.assign(media, {
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
  }));
  document.documentElement.removeAttribute("data-theme");
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  vi.unstubAllGlobals();
});

function firstPaint() {
  const html = readFileSync("index.html", "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("Missing theme initialization script");
  new Function(script)();
}

function changeOS(dark: boolean) {
  osDark = dark;
  act(() => { media.dispatchEvent(new Event("change")); });
}

test.each([false, true])("first paint follows the OS (dark: %s)", (dark) => {
  osDark = dark;
  firstPaint();
  expect(document.documentElement.getAttribute("data-theme")).toBe(dark ? "dark" : "light");
});

test("first paint respects the saved choice, but rejects an unknown value", () => {
  osDark = true;
  store.set("worthnook_theme", "light");
  firstPaint();
  expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  store.set("worthnook_theme", "unknown");
  firstPaint();
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
});

test("blocked storage still permits the OS theme at first paint", () => {
  osDark = true;
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("Storage blocked"); } });
  firstPaint();
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
});

test("the toggle follows OS changes until a person saves a choice", () => {
  firstPaint();
  render(<ThemeProvider><ThemeToggle /></ThemeProvider>);
  changeOS(true);
  expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeTruthy();
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
  expect(store.get("worthnook_theme")).toBe("light");
  changeOS(false);
  changeOS(true);
  expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  expect(screen.getByRole("button", { name: "Switch to dark theme" })).toBeTruthy();
});

test("mount catches an OS change between first paint and render", () => {
  firstPaint();
  osDark = true;
  render(<ThemeProvider><ThemeToggle iconOnly /></ThemeProvider>);
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeTruthy();
});

test("an explicit live choice survives blocked storage and later OS changes", () => {
  firstPaint();
  const blocked = () => { throw new DOMException("Storage blocked", "SecurityError"); };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
  render(<ThemeProvider><ThemeToggle /></ThemeProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
  changeOS(true);
  changeOS(false);
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
});

test("a saved choice stays fixed when the OS changes", () => {
  store.set("worthnook_theme", "light");
  firstPaint();
  render(<ThemeProvider><ThemeToggle /></ThemeProvider>);
  changeOS(true);
  expect(document.documentElement.getAttribute("data-theme")).toBe("light");
});
