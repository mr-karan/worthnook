// Opens a logged-in page on a fresh stack. Shared by the scorer and the explore helper.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Browser, type Page, type Theme, type Viewport } from "./cdp.ts";

const PAGE_HELPER = readFileSync(join(import.meta.dir, "page.js"), "utf8");

export const DESKTOP: Viewport = { name: "desktop", width: 1440, height: 900, dpr: 1, mobile: false };
export const PHONE: Viewport = { name: "phone", width: 390, height: 844, dpr: 2, mobile: true };

export async function openPage(browser: Browser, baseUrl: string, viewport: Viewport, theme: Theme): Promise<Page> {
  const page = await browser.newPage();
  await page.addInitScript(PAGE_HELPER);
  await page.setViewport(viewport);
  await page.setTheme(theme);
  await page.goto(`${baseUrl}/app/overview`);
  // Pages share one cookie jar, so only the first page logs in.
  if (await page.eval<boolean>("location.pathname.startsWith('/app/overview')")) return page;
  await page.goto(`${baseUrl}/app/login`);
  await page.click({ role: "textbox", name: "Username" });
  await page.type("dev");
  await page.click({ role: "textbox", name: "Password" });
  await page.type("devpassword");
  await page.click({ role: "button", name: "Log in" });
  await page.waitFor("location.pathname.startsWith('/app/overview')", "login");
  await page.settle();
  return page;
}
