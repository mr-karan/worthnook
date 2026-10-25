// The screens the scorer checks and the judge sees, and how to reach each one.

import type { Page } from "./cdp.ts";

export interface Screen { id: string; path: string; open?: (page: Page) => Promise<void> }

export const SCREENS: Screen[] = [
  { id: "overview", path: "/app/overview" },
  { id: "activity", path: "/app/transactions" },
  { id: "plan", path: "/app/budget" },
  { id: "insights", path: "/app/insights" },
  { id: "import", path: "/app/import" },
  { id: "accounts", path: "/app/accounts" },
  { id: "settings", path: "/app/settings" },
  {
    id: "log",
    path: "/app/overview",
    open: async (page) => {
      await page.click({ role: "button", name: "Log expense" });
      await page.waitForLocator({ role: "dialog", name: /./ });
    },
  },
  {
    id: "detail",
    path: "/app/transactions",
    open: async (page) => {
      // Desktop opens the row editor first and its Details button; the phone list opens details directly.
      await page.click({ role: "button", name: /^(Edit|Transaction details for) Swiggy$/ });
      if (await page.locate({ role: "button", name: "Details" })) await page.click({ role: "button", name: "Details" });
      await page.waitForLocator({ role: "dialog", name: /./ });
    },
  },
];

/** Text-on-surface pairs need 4.5:1; borders and focus rings need 3:1. */
export const TOKEN_PAIRS: [string, string, number][] = [
  ["foreground", "background", 4.5],
  ["foreground", "card", 4.5],
  ["foreground", "popover", 4.5],
  ["foreground", "muted", 4.5],
  ["muted-foreground", "background", 4.5],
  ["muted-foreground", "card", 4.5],
  ["muted-foreground", "muted", 4.5],
  ["muted-foreground", "popover", 4.5],
  ["primary-foreground", "primary", 4.5],
  ["primary", "background", 4.5],
  ["primary", "card", 4.5],
  ["destructive", "background", 4.5],
  ["destructive-foreground", "destructive", 4.5],
  ["positive", "background", 4.5],
  ["positive", "card", 4.5],
  ["warning", "background", 4.5],
  ["transfer", "background", 4.5],
  ["met", "background", 4.5],
  ["money-out", "background", 4.5],
  ["foreground", "money-in-soft", 4.5],
  ["foreground", "warning-soft", 4.5],
  ["foreground", "money-out-soft", 4.5],
  ["sidebar-foreground", "sidebar", 4.5],
  ["sidebar-accent-foreground", "sidebar-accent", 4.5],
  ["control-border", "background", 3],
  ["ring", "background", 3],
];

/** Route changes go through the app's own links, as a person would navigate. */
export const ROUTE_STEPS: { from: string; link: RegExp }[] = [
  { from: "/app/overview", link: /^(\d+ )?Activity( \d+)?$/ },
  { from: "/app/transactions", link: /^Plan$/ },
  { from: "/app/budget", link: /^Overview$/ },
  { from: "/app/overview", link: /^Insights$/ },
];
