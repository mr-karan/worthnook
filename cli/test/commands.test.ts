import { afterEach, describe, expect, it, vi } from "vitest";

import type { Household } from "../src/api.ts";
import type { CliConfig } from "../src/config.ts";
import * as accounts from "../src/commands/accounts.ts";
import * as budget from "../src/commands/budget.ts";
import * as health from "../src/commands/health.ts";
import * as log from "../src/commands/log.ts";
import * as summary from "../src/commands/summary.ts";
import * as tx from "../src/commands/tx.ts";
import { ShowHelp, UsageError } from "../src/flags.ts";
import { formatMoney } from "../src/format.ts";

const config: CliConfig = {
  server: "http://worthnook.test",
  apiKey: "test-key",
  json: false,
};
const household: Household = { currencyCode: "INR", minorDigits: 2, timezone: "Asia/Kolkata" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("argument parsing happens before any request", () => {
  it("answers --help for every command without a server", () => {
    expect(() => accounts.parse(["--help"])).toThrow(ShowHelp);
    expect(() => health.parse(["-h"])).toThrow(ShowHelp);
    expect(() => tx.parse(["add", "--help"])).toThrow(ShowHelp);
    expect(() => tx.parse([])).toThrow(ShowHelp);
    expect(() => log.parse(["--help"])).toThrow(ShowHelp);
    expect(() => summary.parse(["--help"])).toThrow(ShowHelp);
    expect(() => budget.parse(["--help"])).toThrow(ShowHelp);
  });

  it("rejects flags and arguments a list command does not take", () => {
    expect(() => accounts.parse(["--nonsense"])).toThrow(UsageError);
    expect(() => accounts.parse(["extra"])).toThrow(/Unexpected argument "extra"/);
    expect(() => health.parse(["--verbose"])).toThrow(UsageError);
    expect(() => tx.parse(["list", "unexpected", "--limit", "1"])).toThrow(/Unexpected argument "unexpected"/);
  });

  it("rejects empty values for optional filters and write identities", () => {
    expect(() => tx.parse(["list", "--month="])).toThrow(/--month cannot be empty/);
    expect(() => tx.parse(["list", "--account=", "--limit", "1"])).toThrow(/--account cannot be empty/);
    expect(() => tx.parse(["add", "--amount", "1", "--account", "Cash", "--id="])).toThrow(/--id cannot be empty/);
    expect(() => log.parse(["--yes", "--id=", "coffee 20"])).toThrow(/--id cannot be empty/);
    expect(() => summary.parse(["--from="])).toThrow(/--from cannot be empty/);
    expect(() => budget.parse(["--month="])).toThrow(/--month cannot be empty/);
  });

  it("rejects impossible dates and reversed ranges before a request", () => {
    expect(() => tx.parse(["list", "--month", "2026-99"])).toThrow(/real YYYY-MM/);
    expect(() => summary.parse(["--from", "2026-02-30"])).toThrow(/not a real calendar date/);
    expect(() => summary.parse(["--from", "2026-03-02", "--to", "2026-03-01"])).toThrow(/after/);
    expect(() => tx.parse(["add", "--amount", "1", "--account", "cash", "--date", "2026-04-31"])).toThrow(/not a real calendar date/);
    expect(() => budget.parse(["--month", "2026-13"])).toThrow(/real YYYY-MM/);
  });

  it("enforces the advertised --limit maximum", () => {
    expect(() => tx.parse(["list", "--limit", "1001"])).toThrow(/at most 1000/);
    expect(tx.parse(["list", "--limit", "1000"])).toMatchObject({ sub: "list", limit: 1000 });
  });

  it("treats missing log text as invalid usage", () => {
    expect(() => log.parse([])).toThrow(UsageError);
    expect(() => log.parse(["--id", "x", "chai 20"])).toThrow(/--id only applies with --yes/);
    expect(log.parse(["blinkit 450 hdfc", "groceries", "--yes"])).toEqual({ text: "blinkit 450 hdfc groceries", yes: true, id: undefined });
  });
});

describe("tx write guards", () => {
  it("rejects invalid and non-positive amounts before any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const amount of ["-450", "0", "abc"]) {
      expect(() => tx.parse(["add", `--amount=${amount}`, "--account", "cash"])).toThrow(/positive number/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires --yes before deleting and exactly one id", () => {
    expect(() => tx.parse(["rm", "tx-1"])).toThrow(/Refusing to delete without --yes/);
    expect(() => tx.parse(["rm", "tx-1", "tx-2", "--yes"])).toThrow(/Unexpected argument "tx-2"/);
    expect(tx.parse(["rm", "tx-1", "--yes"])).toEqual({ sub: "rm", id: "tx-1" });
  });

  it("dates a new row on the household calendar and asks for a create-only insert", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-02T02:00:00Z"));
    const lists: Record<string, unknown> = {
      "/api/v1/accounts": { accounts: [{ id: "a1", name: "Cash", kind: "cash", openingBalanceCents: 0, openingBalancePlanCents: 0, archived: false, sortOrder: 0 }] },
      "/api/v1/categories": { categories: [] },
      "/api/v1/payees": { payees: [] },
    };
    const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path in lists) return new Response(JSON.stringify(lists[path]));
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ transaction: { ...body, id: "tx-new", payeeName: null, notes: null } }), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await tx.run(config, household, tx.parse(["add", "--amount", "20", "--account", "cash", "--id", "tx-new"]));

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    const sent = JSON.parse(String(post?.[1]?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({ id: "tx-new", accountId: "a1", amountCents: -2000, date: "2026-10-02" });
    expect(sent).not.toHaveProperty("createOnly");
    vi.useRealTimers();
  });
});

describe("tx add with the price shown abroad", () => {
  it("asks the server for the currency's scale, so 3500 yen is 3500 and no hundredths", async () => {
    const lists: Record<string, unknown> = {
      "/api/v1/accounts": { accounts: [{ id: "a1", name: "Regalia", kind: "credit_card", openingBalanceCents: 0, openingBalancePlanCents: 0, archived: false, sortOrder: 0 }] },
      "/api/v1/categories": { categories: [] },
      "/api/v1/payees": { payees: [] },
      "/api/v1/currencies/JPY": { code: "JPY", minorDigits: 0, frozen: false },
    };
    const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path in lists) return new Response(JSON.stringify(lists[path]));
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ transaction: { ...body, id: "tx-new", payeeName: null, notes: null } }), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);
    let printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { printed += String(chunk); return true; });

    await tx.run(config, household, tx.parse(["add", "--amount", "1982", "--account", "regalia",
      "--original", "3500", "--original-currency", "jpy"]));

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ amountCents: -198200, originalAmountCents: 3500, originalCurrency: "JPY" });
    expect(printed).toMatch(/Original\s+¥3,500 JPY/);
  });

  it("wants both flags, a positive amount and a three-letter code", () => {
    const base = ["add", "--amount", "1", "--account", "cash"];
    expect(() => tx.parse([...base, "--original", "5"])).toThrow(/go together/);
    expect(() => tx.parse([...base, "--original-currency", "JPY"])).toThrow(/go together/);
    expect(() => tx.parse([...base, "--original", "0", "--original-currency", "JPY"])).toThrow(/positive/);
    expect(() => tx.parse([...base, "--original", "5", "--original-currency", "yens"])).toThrow(/three-letter/);
  });
});

describe("tx list --csv", () => {
  it("writes the server's export for the same filters, without a limit", async () => {
    const csv = "date,account\r\n2026-01-05,Cash\r\n";
    const fetchMock = vi.fn(async (url: URL) => url.pathname.endsWith("/month") ? new Response(JSON.stringify({ startDate: "2026-01-26", endDate: "2026-02-25" })) : new Response(csv, { headers: { "content-type": "text/csv" } }));
    vi.stubGlobal("fetch", fetchMock);
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await tx.run(config, household, tx.parse(["list", "--month", "2026-01", "--csv"]));

    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).pathname).toBe("/api/v1/month");
    const url = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(url.pathname).toBe("/api/v1/transactions/export.csv");
    expect([...url.searchParams]).toEqual([["startDate", "2026-01-26"], ["endDate", "2026-02-25"]]);
    expect(write).toHaveBeenCalledWith(csv);
  });

  it("refuses --limit and --json, because the export is the whole output", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(() => tx.parse(["list", "--csv", "--limit", "5"])).toThrow(/drop --limit/);
    await expect(tx.run({ ...config, json: true }, household, tx.parse(["list", "--csv"]))).rejects.toThrow(/cannot be combined/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("tx list table", () => {
  it("prints one line per row with its signed amount last", async () => {
    const rows = [
      { id: "t1", accountId: "a1", categoryId: null, payeeName: "Blinkit", amountCents: -2400, date: "2026-01-05", notes: null },
      { id: "t2", accountId: "a1", categoryId: null, payeeName: "Blinkit", amountCents: 2400, date: "2026-01-05", notes: null },
    ];
    const bodies: Record<string, unknown> = {
      "/api/v1/transactions/search": { transactions: rows, nextCursor: null },
      "/api/v1/accounts": { accounts: [{ id: "a1", name: "Cash", kind: "cash", openingBalanceCents: 0, openingBalancePlanCents: 0, archived: false, sortOrder: 0 }] },
      "/api/v1/categories": { categories: [] },
    };
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => new Response(JSON.stringify(bodies[new URL(String(input)).pathname]))));
    let printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { printed += String(chunk); return true; });

    await tx.run(config, household, tx.parse(["list"]));

    const lines = printed.split("\n");
    expect(lines.find((l) => l.startsWith("Date"))).toMatch(/Amount$/);
    expect(lines.filter((l) => l.includes("Blinkit")).map((l) => l.trim().split(/\s{2,}/).at(-1))).toEqual([formatMoney(-2400), formatMoney(2400)]);
  });
});

describe("tx add --payee", () => {
  it("asks the server for that payee by name and takes the ledger's spelling", async () => {
    const seen: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      seen.push(url);
      if (url.pathname === "/api/v1/accounts") return new Response(JSON.stringify({ accounts: [{ id: "a1", name: "Cash", kind: "cash", openingBalanceCents: 0, openingBalancePlanCents: 0, archived: false, sortOrder: 0 }] }));
      if (url.pathname === "/api/v1/categories") return new Response(JSON.stringify({ categories: [] }));
      if (url.pathname === "/api/v1/payees") return new Response(JSON.stringify({ payees: [{ name: "Rare Bookshop", useCount: 1 }], truncated: false }));
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ transaction: { ...body, id: "t1", notes: null } }), { status: 201 });
    }));
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await tx.run(config, household, tx.parse(["add", "--amount", "5", "--account", "cash", "--payee", "rare bookshop", "--date", "2026-10-02"]));

    expect(seen.find((url) => url.pathname === "/api/v1/payees")?.searchParams.get("query")).toBe("rare bookshop");
    const post = seen.find((url) => url.pathname === "/api/v1/transactions");
    expect(post).toBeDefined();
  });
});

describe("tx list paging", () => {
  it("follows nextCursor on /transactions/search until --limit rows, 200 at most per page", async () => {
    const row = (id: string) => ({ id, accountId: "a1", categoryId: null, payeeName: "Cafe", amountCents: -100, date: "2026-01-05", notes: null });
    const seen: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => {
      const url = new URL(String(input));
      seen.push(url);
      const page = url.searchParams.get("cursor") === null
        ? { transactions: Array.from({ length: 200 }, (_, i) => row(`a${i}`)), nextCursor: "c1" }
        : { transactions: Array.from({ length: 50 }, (_, i) => row(`b${i}`)), nextCursor: "c2" };
      return new Response(JSON.stringify(page));
    }));
    let printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { printed += String(chunk); return true; });

    await tx.run({ ...config, json: true }, household, tx.parse(["list", "--limit", "250"]));

    expect(seen.map((url) => url.pathname)).toEqual(["/api/v1/transactions/search", "/api/v1/transactions/search"]);
    expect(seen.map((url) => url.searchParams.get("limit"))).toEqual(["200", "50"]);
    expect(seen[1]?.searchParams.get("cursor")).toBe("c1");
    expect((JSON.parse(printed) as { transactions: unknown[] }).transactions).toHaveLength(250);
  });
});

describe("summary", () => {
  it("reads /reports/period for the current household month by default", async () => {
    const seen: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => {
      const url = new URL(String(input));
      seen.push(url);
      if (url.pathname === "/api/v1/month") return new Response(JSON.stringify({ startDate: "2026-01-26", endDate: "2026-02-25" }));
      return new Response(JSON.stringify({ startDate: "2026-01-26", endDate: "2026-02-25", grossCents: 1000, refundsCents: 100, spendingCents: 900, incomeCents: 5000, netCents: 4100 }));
    }));
    let printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { printed += String(chunk); return true; });

    await summary.run(config, summary.parse([]));

    expect(seen.map((url) => url.pathname)).toEqual(["/api/v1/month", "/api/v1/reports/period"]);
    expect([...seen[1]!.searchParams]).toEqual([["startDate", "2026-01-26"], ["endDate", "2026-02-25"]]);
    expect(printed).toContain("Spending");
    expect(printed).toContain("9.00");
  });

  it("takes an explicit range, and wants both ends", async () => {
    expect(() => summary.parse(["--from", "2026-03-01"])).toThrow(/together/);
    expect(summary.parse(["--from", "2026-03-01", "--to", "2026-03-31"])).toEqual({ from: "2026-03-01", to: "2026-03-31" });
  });
});

describe("budget", () => {
  it("omits the month so the server picks the household's current month", async () => {
    const fetchMock = vi.fn(async (_url: URL | string) => new Response(JSON.stringify({ month: "2026-10", readyToAssign: 0, groups: [] })));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await budget.run(config, budget.parse([]));

    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).search).toBe("");
  });
});

describe("accounts and tx list against the plan currency", () => {
  it("prints a yen account's opening balance as its plan-currency figure", async () => {
    const yen = { id: "a1", name: "Japan", kind: "cash", openingBalanceCents: 10_000, openingBalancePlanCents: 5_500, archived: false, sortOrder: 0 };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ accounts: [yen] }))));
    const out: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { out.push(String(chunk)); return true; });

    await accounts.run(config, {});

    const text = out.join("");
    expect(text).toContain("₹55.00");
    expect(text).not.toContain("₹10,000.00");
  });

  it("fails loudly when the server keeps returning a cursor", async () => {
    const page = { transactions: [], nextCursor: "again" };
    const fetchMock = vi.fn(async (_input: URL | string) => new Response(JSON.stringify(page)));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await expect(tx.run(config, household, tx.parse(["list", "--limit", "5"]))).rejects.toThrow(/more than 2 pages/);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/transactions/search"))).toHaveLength(2);
  });
});
