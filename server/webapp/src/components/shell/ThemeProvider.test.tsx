/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { LOOKS } from "@/lib/look";
import { AppearancePanel } from "@/pages/settings/AppearancePanel";
import { mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import page from "../../../index.html?raw";
import { ThemeProvider } from "./ThemeProvider";

const root = document.documentElement;
const drawn = () => [root.getAttribute("data-look"), root.getAttribute("data-theme")];
const sheet = (look: string) => document.querySelector<HTMLLinkElement>(`link[data-look-sheet="${look}"]`)!;
const arrive = (look: string, event = "load") => act(async () => { sheet(look).dispatchEvent(new Event(event)); });
const option = (name: string) => screen.getByRole("button", { name });

/** Runs the script index.html runs before the first paint. */
function firstPaint(): string {
  const write = vi.spyOn(document, "write").mockImplementation(() => undefined);
  new Function(page.match(/<script>([\s\S]*?)<\/script>/)![1]!)();
  const written = write.mock.calls.flat().join("");
  write.mockRestore();
  return written;
}

function open() {
  const calls = mockServer({});
  renderPage("/settings", <ThemeProvider><input aria-label="Note" /><AppearancePanel /></ThemeProvider>);
  return calls;
}

beforeEach(() => stubMatchMedia());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.head.replaceChildren();
  root.removeAttribute("data-look");
  root.removeAttribute("data-theme");
});

test("choosing a theme changes the open page once its stylesheet is here, and keeps what was typed", async () => {
  const calls = open();
  const note = screen.getByLabelText<HTMLInputElement>("Note");
  fireEvent.change(note, { target: { value: "half a sentence" } });
  const before = calls.length;
  fireEvent.click(option("Notebook"));
  expect(drawn()).toEqual(["original", "light"]);
  await arrive("ledger");
  expect(drawn()).toEqual(["ledger", "light"]);
  expect(option("Notebook").getAttribute("aria-pressed")).toBe("true");
  expect(option("Original").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByLabelText("Note")).toBe(note);
  expect(note.value).toBe("half a sentence");
  expect(calls.length).toBe(before);

  fireEvent.click(option("Dark"));
  expect(drawn()).toEqual(["ledger", "dark"]);
  expect(localStorage.getItem("worthnook_look")).toBe("ledger");
  expect(localStorage.getItem("worthnook_theme")).toBe("dark");
});

test("looking at a theme without choosing it changes nothing", async () => {
  open();
  await arrive("soft");
  fireEvent.mouseOver(option("Soft"));
  fireEvent.pointerEnter(option("Soft"));
  act(() => option("Soft").focus());
  expect(drawn()).toEqual(["original", "light"]);
  expect(localStorage.getItem("worthnook_look")).toBeNull();
});

test("the last theme chosen wins, whichever stylesheet arrives first", async () => {
  open();
  fireEvent.click(option("Notebook"));
  fireEvent.click(option("Plain"));
  await arrive("plain");
  await arrive("ledger");
  expect(drawn()).toEqual(["plain", "light"]);
  expect(localStorage.getItem("worthnook_look")).toBe("plain");
});

test("a theme that cannot be loaded says so, saves nothing and can be tried again", async () => {
  open();
  fireEvent.click(option("Soft"));
  await arrive("soft", "error");
  expect(await screen.findByText(/Could not load that theme/)).toBeTruthy();
  expect(drawn()).toEqual(["original", "light"]);
  expect(localStorage.getItem("worthnook_look")).toBeNull();
  fireEvent.click(option("Soft"));
  await arrive("soft");
  expect(drawn()).toEqual(["soft", "light"]);
});

test("a choice made in another tab arrives here", async () => {
  open();
  localStorage.setItem("worthnook_look", "plain");
  localStorage.setItem("worthnook_theme", "dark");
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "worthnook_look" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "worthnook_theme" }));
  });
  await arrive("plain");
  expect(drawn()).toEqual(["plain", "dark"]);
});

test.each(LOOKS)("a reload draws %s before the app starts, and the app keeps it", (look) => {
  localStorage.setItem("worthnook_look", look);
  localStorage.setItem("worthnook_theme", "dark");
  const written = firstPaint();
  expect(drawn()).toEqual([look, "dark"]);
  if (look === "original") expect(written).toBe("");
  else expect(written).toContain(`href="/app/looks/${look}.css"`);
  open();
  expect(drawn()).toEqual([look, "dark"]);
});

test("a saved theme this version does not know is drawn as Original", () => {
  localStorage.setItem("worthnook_look", "neon");
  expect(firstPaint()).toBe("");
  expect(drawn()).toEqual(["original", "light"]);
});

test("if a saved theme's stylesheet is missing, the page is drawn as Original and the choice is kept", () => {
  localStorage.setItem("worthnook_look", "soft");
  document.head.innerHTML = firstPaint();
  sheet("soft").dispatchEvent(new Event("error"));
  open();
  expect(drawn()).toEqual(["original", "light"]);
  expect(localStorage.getItem("worthnook_look")).toBe("soft");
});
