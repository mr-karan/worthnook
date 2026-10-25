// The five core tasks, driven the way a person would do them. Each returns once the app shows the task is done.

import type { Page } from "./cdp.ts";

export interface Task { id: string; title: string; start: string; run: (page: Page, ctx: { today: string; statementCsv: string }) => Promise<void> }

const DIALOG = "[role=dialog]:not([data-slot=toast])";

const dialogClosed = `!document.querySelector('${DIALOG}')`;

export const TASKS: Task[] = [
  {
    id: "log-expense",
    title: "Log an expense from the top bar",
    start: "/app/overview",
    run: async (page) => {
      await page.click({ role: "button", name: "Log expense" });
      await page.waitFor("document.activeElement?.getAttribute('aria-label') === 'Transaction line'", "line field focus");
      await page.type("swiggy 340");
      await page.waitFor("!document.querySelector('[aria-label=\"Read the line\"]')?.disabled", "line ready");
      await page.press("Enter");
      await page.waitFor("document.querySelector('#qa-amount')?.value === '340.00'", "draft amount");
      await page.click({ role: "button", name: "Log expense", within: DIALOG });
      await page.waitFor(dialogClosed, "dialog closed");
    },
  },
  {
    id: "fix-category",
    title: "Find and fix a wrong category in Activity",
    start: "/app/overview",
    run: async (page) => {
      await page.click({ role: "link", name: /^(\d+ )?Activity( \d+)?$/ });
      await page.click({ role: "textbox", name: "Search transactions" });
      await page.type("Fabindia");
      await page.waitFor("[...document.querySelectorAll('button')].filter((b) => /^(Edit|Transaction details for) /.test(b.getAttribute('aria-label') ?? '')).every((b) => b.getAttribute('aria-label').endsWith('Fabindia'))", "search results");
      await page.waitFor("/^\\d+ match/.test(document.querySelector('[aria-label=\"Search scope\"]')?.textContent ?? '')", "search count");
      await page.click({ role: "button", name: "Shopping" });
      await page.waitForLocator({ role: "textbox", name: "Find category" });
      await page.type("Gifts");
      await page.click({ role: "option", name: /^Gifts & Festivals\b/ });
      await page.waitFor("![...document.querySelectorAll('#main-content button')].some((b) => b.textContent.trim() === 'Shopping') && !document.querySelector('[aria-busy=true]')", "category saved");
    },
  },
  {
    id: "assign-plan",
    title: "Assign money in Plan until Ready to Assign is 0",
    start: "/app/overview",
    run: async (page) => {
      await page.click({ role: "link", name: /^Plan$/ });
      const rta = "(document.querySelector('#main-content').innerText.match(/ready to assign\\s*₹\\s?([\\d,]+\\.\\d\\d)/i)?.[1] ?? null)";
      await page.waitFor(rta, "Ready to Assign figure");
      const figure = (await page.eval<string>(rta)).replace(/,/g, "");
      await page.click({ role: "button", name: /^Edit assigned amount for Investments\b/ });
      await page.waitForLocator({ role: "textbox", name: "Assigned to Investments" });
      await page.type(figure);
      await page.press("Enter");
      await page.waitFor("/ready to assign\\s*₹\\s?0\\.00/i.test(document.querySelector('#main-content').innerText)", "Ready to Assign is zero");
    },
  },
  {
    id: "add-bank-message",
    title: "Add a waiting bank message",
    start: "/app/overview",
    run: async (page, { today }) => {
      await page.click({ role: "link", name: /^(\d+ )?Activity( \d+)?$/ });
      await page.click({ role: "button", name: "Add it" });
      await page.waitForLocator({ role: "dialog", name: /./ });
      await page.click({ role: "textbox", name: "Amount", within: DIALOG });
      await page.selectAll();
      await page.type("240");
      await page.click({ role: "combobox", name: "Payee", within: DIALOG });
      await page.type("Chai Point");
      await page.click({ role: "combobox", name: "Account", within: DIALOG });
      await page.click({ role: "option", name: /^PhonePe Wallet\b/ });
      if (!(await page.valueOf({ role: "textbox", name: "Date", within: DIALOG }))) {
        await page.click({ role: "textbox", name: "Date", within: DIALOG });
        await page.type(today);
      }
      await page.click({ role: "button", name: /^(Log expense|Add)$/, within: DIALOG });
      await page.waitFor(dialogClosed, "dialog closed");
      await page.waitFor("![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Add it')", "notice gone");
    },
  },
  {
    id: "import-statement",
    title: "Import a statement up to the review step",
    start: "/app/overview",
    run: async (page, { statementCsv }) => {
      await page.click({ role: "link", name: /^(\d+ )?Activity( \d+)?$/ });
      await page.click({ role: "link", name: "Upload statement" });
      await page.waitFor("document.querySelector('input[type=file]')", "file input");
      // Choosing the file is one click on the drop zone; the native picker is replaced by setting the file.
      page.clicks++;
      await page.setFiles("input[type=file]", [statementCsv]);
      await page.waitFor("/Added \\d+|Check the rows|\\d+ rows?/.test(document.querySelector('#main-content').innerText) && !document.querySelector('[aria-label=\"Reading the statement\"]')", "statement rows", 30_000);
    },
  },
];
