import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { BackupSchedule } from "../config.ts";
import { migratedTestDb } from "../db/test_database.ts";
import * as schema from "../db/schema.ts";
import { type BackupStatus, nothingToBackUp, STARTUP_DELAY_MS, startBackupScheduler, type SetTimer } from "./scheduler.ts";

const HOUR_MS = 60 * 60 * 1000;
const roots: string[] = [];
let lines: Array<Record<string, unknown>> = [];

beforeEach(() => {
  lines = [];
  const capture = (line: unknown) => {
    lines.push(JSON.parse(String(line)) as Record<string, unknown>);
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function workspace(): Promise<{ dbPath: string; schedule: BackupSchedule }> {
  const root = await mkdtemp(join(tmpdir(), "worthnook-scheduler-test-"));
  roots.push(root);
  const dbPath = join(root, "worthnook.db");
  const db = new Database(dbPath);
  db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY)");
  db.close();
  return { dbPath, schedule: { dir: join(root, "backups"), intervalHours: 24, keep: 2 } };
}

/** Timers that fire only when the test says so, and a clock it moves by hand. */
function manualTime(start = "2026-09-01T00:00:00.000Z") {
  let nowMs = Date.parse(start);
  const armed: Array<{ callback: () => void; delayMs: number; cancelled: boolean }> = [];
  const setTimer: SetTimer = (callback, delayMs) => {
    const timer = { callback, delayMs, cancelled: false };
    armed.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  return {
    armed,
    now: () => new Date(nowMs),
    setTimer,
    /** Advance to the latest armed timer, fire it, and wait for the run to re-arm. A slow disk can take seconds. */
    async fire(): Promise<void> {
      const timer = armed.at(-1);
      if (!timer || timer.cancelled) throw new Error("no timer armed");
      nowMs += timer.delayMs;
      const count = armed.length;
      timer.callback();
      await vi.waitFor(() => expect(armed.length).toBe(count + 1), { timeout: 10_000 });
    },
  };
}

function events(name: string): Array<Record<string, unknown>> {
  return lines.filter((line) => line.event === name);
}

describe("backup scheduler", { timeout: 45_000 }, () => {
  test("backs up shortly after start when there is no backup, then once per interval", async () => {
    const { dbPath, schedule } = await workspace();
    const time = manualTime();
    const scheduler = await startBackupScheduler({ dbPath, schedule, ...time });

    expect(time.armed.map((t) => t.delayMs)).toEqual([STARTUP_DELAY_MS]);
    expect(events("backup_scheduler_started")).toHaveLength(1);
    await time.fire();

    const pointer = JSON.parse(await readFile(join(schedule.dir, "current.json"), "utf8")) as {
      generation: string;
    };
    expect(await readdir(join(schedule.dir, "generations"))).toEqual([pointer.generation]);
    const [succeeded] = events("backup_succeeded");
    expect(succeeded).toMatchObject({ generation: pointer.generation });
    expect(succeeded?.bytes).toBeGreaterThan(0);
    expect(typeof succeeded?.durationMs).toBe("number");
    expect(time.armed.at(-1)?.delayMs).toBe(24 * HOUR_MS);
    await scheduler.stop();
  });

  test("a recent backup delays the first run until it is one interval old", async () => {
    const { dbPath, schedule } = await workspace();
    await writePointer(schedule.dir, "2026-08-31T23:00:00.000Z");
    const time = manualTime("2026-09-01T00:00:00.000Z");
    const scheduler = await startBackupScheduler({ dbPath, schedule, ...time });

    expect(time.armed.map((t) => t.delayMs)).toEqual([23 * HOUR_MS]);
    await scheduler.stop();
  });

  test("a stale backup runs shortly after start", async () => {
    const { dbPath, schedule } = await workspace();
    await writePointer(schedule.dir, "2026-08-30T00:00:00.000Z");
    const time = manualTime("2026-09-01T00:00:00.000Z");
    const scheduler = await startBackupScheduler({ dbPath, schedule, ...time });

    expect(time.armed.map((t) => t.delayMs)).toEqual([STARTUP_DELAY_MS]);
    await scheduler.stop();
  });

  test("keeps only the configured number of generations", async () => {
    const { dbPath, schedule } = await workspace();
    const time = manualTime();
    const scheduler = await startBackupScheduler({ dbPath, schedule, ...time });
    for (let run = 0; run < 4; run++) await time.fire();

    const generations = (await readdir(join(schedule.dir, "generations"))).sort();
    const succeeded = events("backup_succeeded").map((line) => line.generation);
    expect(succeeded).toHaveLength(4);
    expect(generations).toEqual(succeeded.slice(2));
    expect(events("backup_pruned").flatMap((line) => line.deleted)).toEqual(succeeded.slice(0, 2));
    await scheduler.stop();
  });

  test("a failed backup is logged, does not throw, and waits for the next interval", async () => {
    const { dbPath, schedule } = await workspace();
    await rm(dbPath);
    const time = manualTime();
    const scheduler = await startBackupScheduler({ dbPath, schedule, ...time });
    await time.fire();

    expect(events("backup_failed")).toEqual([
      expect.objectContaining({ level: "error", err: `Database does not exist: ${dbPath}` }),
    ]);
    expect(events("backup_succeeded")).toEqual([]);
    expect(time.armed.at(-1)?.delayMs).toBe(24 * HOUR_MS);
    await scheduler.stop();
  });

  test("a failure is kept with what to do about it until a backup succeeds", async () => {
    const { dbPath, schedule } = await workspace();
    const status: BackupStatus = { failure: null };
    const time = manualTime();
    // A file where the folder should be, because a test may run as root, whom no permission stops.
    await writeFile(schedule.dir, "");
    const scheduler = await startBackupScheduler({ dbPath, schedule, status, ...time });
    await time.fire();
    expect(status.failure).toEqual({ at: time.now().getTime(), reason: "The server's log says why." });
    await rm(schedule.dir);
    await time.fire();
    expect(status.failure).toBeNull();
    await scheduler.stop();
  });

  test("a server nobody has set up makes no backup, and starts soon after somebody does", async () => {
    const { dbPath, schedule } = await workspace();
    const ledger = migratedTestDb();
    const time = manualTime();
    const scheduler = await startBackupScheduler({ dbPath, schedule, skip: () => nothingToBackUp(ledger), ...time });
    await time.fire();
    expect(events("backup_started")).toEqual([]);
    expect(time.armed.at(-1)?.delayMs).toBeLessThan(HOUR_MS);
    ledger.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
    await time.fire();
    expect(events("backup_succeeded")).toHaveLength(1);
    await scheduler.stop();
  });

  test("a held lock fails the run without removing the lock", async () => {
    const { dbPath, schedule } = await workspace();
    const time = manualTime();
    const scheduler = await startBackupScheduler({ dbPath, schedule, ...time });
    await mkdir(schedule.dir, { recursive: true });
    const lockPath = join(schedule.dir, ".worthnook-backup.lock");
    await writeFile(lockPath, "held\n");
    await time.fire();

    expect(events("backup_failed")[0]?.err).toContain("Another backup is running");
    expect(await readFile(lockPath, "utf8")).toBe("held\n");
    await scheduler.stop();
  });

  test("stop cancels the next run and arms nothing after a run in progress", async () => {
    const { dbPath, schedule } = await workspace();
    const time = manualTime();
    const scheduler = await startBackupScheduler({ dbPath, schedule, ...time });
    const first = time.armed[0];
    if (!first) throw new Error("no timer armed");

    first.callback();
    await scheduler.stop();
    expect(events("backup_succeeded")).toHaveLength(1);
    expect(time.armed).toHaveLength(1);

    const idle = await startBackupScheduler({ dbPath, schedule, ...time });
    await idle.stop();
    expect(time.armed.at(-1)?.cancelled).toBe(true);
  });
});

async function writePointer(dir: string, createdAt: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "current.json"),
    JSON.stringify({
      formatVersion: 1,
      generation: "20260831T230000000Z-00000000-0000-4000-8000-000000000000",
      createdAt,
    }),
  );
}
