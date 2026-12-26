import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { afterEach, expect, test, vi } from "vitest";

import { planAndBills } from "../src/bills/summary.ts";
import { validateProjectedState } from "../src/db/integrity.ts";
import * as schema from "../src/db/schema.ts";
import { periodFlows } from "../src/repos/overview.ts";
import { applyPlan, previewPlan } from "../src/repos/planning.ts";
import { spendingRoom } from "../src/reports/outlook.ts";

afterEach(() => vi.useRealTimers());

test.each(["2026-01-01", "2026-02-28", "2028-02-29", "2026-04-30", "2026-12-16", "2026-12-31"])(
  "the household can plan payday and try the birthday dinner on %s", today => {
    const dir = mkdtempSync(join(tmpdir(), "worthnook-seed-"));
    const path = join(dir, "test.db");
    const instant = today + "T06:00:00Z";
    const sqlite = new Database(path);
    try {
      const seed = spawnSync("bun", ["-e", `import { setSystemTime } from "bun:test";
        setSystemTime(new Date("${instant}")); await import("./scripts/seed-demo.ts")`, "seed-demo.ts", "--dev-passwords"],
        { env: { ...process.env, WORTHNOOK_DB_PATH: path, WORTHNOOK_TIMEZONE: "Asia/Kolkata" }, encoding: "utf8" });
      expect(seed.status, seed.stderr).toBe(0);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(instant));
      const db = drizzle(sqlite, { schema });
      validateProjectedState(db);
      const month = today.slice(0, 7);
      const { budget, bills } = planAndBills(db, month, today);
      expect(budget.readyToAssign).toBe(12_500_00);
      expect(spendingRoom(db).availableCents).toBeGreaterThan(5_832_00);
      expect(db.select().from(schema.users).all().map(u => u.role).sort()).toEqual(["member", "owner"]);
      expect(periodFlows(db, month + "-01", today).flows.investingCents).toBe(25_000_00);
      expect(bills.dueSoon.some(r => r.canMarkPaid && r.bill.name === "ACT Fibernet")).toBe(true);
      expect(bills.reminders.filter(r => r.kind === "card" && !r.covered).map(r => r.shortCents)).toEqual([2_500_00]);

      const categories = budget.groups.flatMap(g => g.categories);
      const category = (name: string) => categories.find(c => c.categoryName === name)!.categoryId;
      const dinner = previewPlan(db, { month, scenario: { kind: "purchase", categoryId: category("Eating out"),
        fromCategoryId: category("Vacation"), amountCents: 9_000_00 } });
      expect(dinner.changes).toContainEqual(expect.objectContaining({ categoryName: "Eating out", beforeCents: 5_832_00, afterCents: 0 }));
      expect(dinner.changes).toContainEqual(expect.objectContaining({ categoryName: "Vacation", beforeCents: 60_000_00,
        afterCents: 56_832_00, monthlyPaceCents: 7_000_00, goalDelayDays: Math.ceil(3168 / 7000 * budget.period.totalDays) }));
      const payday = previewPlan(db, { month, scenario: { kind: "payday" } });
      expect(applyPlan(db, payday).readyToAssign).toBe(0);
      validateProjectedState(db);
    } finally {
      sqlite.close();
      rmSync(dir, { recursive: true });
    }
  },
);

test("sample data never touches a ledger outside a demo or a throwaway path", () => {
  // The working directory is neither data/dev nor the temp directory.
  const dir = mkdtempSync(join(process.cwd(), ".seed-guard-"));
  const path = join(dir, "real.db");
  try {
    const seed = spawnSync("bun", ["scripts/seed-demo.ts", "--force"],
      { env: { ...process.env, WORTHNOOK_DB_PATH: path, WORTHNOOK_DEMO_MODE: "false" }, encoding: "utf8" });
    expect(seed.status).toBe(1);
    expect(seed.stderr).toContain("Nothing was changed.");
    expect(existsSync(path)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
