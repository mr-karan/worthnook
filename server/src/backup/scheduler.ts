import type { BackupSchedule } from "../config.ts";
import { log } from "../log.ts";
import { createOnlineBackup, readBackupPointer } from "./online_backup.ts";
import { pruneGenerations } from "./retention.ts";

export type SetTimer = (callback: () => void, delayMs: number) => () => void;

export interface BackupScheduler {
  /** Cancel the next run and wait for a run in progress to finish. */
  stop(): Promise<void>;
}

/** A due backup waits this long after boot, so it does not compete with
 *  startup migrations and planner maintenance. */
export const STARTUP_DELAY_MS = 30_000;

const HOUR_MS = 60 * 60 * 1000;

const unrefTimer: SetTimer = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
};

/**
 * Backs up `dbPath` every `schedule.intervalHours`, then prunes to `schedule.keep`. The age of
 * `current.json` sets the first run, so a restart does not reset the clock and no job table is
 * needed. The next timer arms only after a run settles, so runs never overlap in-process (the lock
 * file covers other processes). A failure is logged and waits for the next interval.
 */
export async function startBackupScheduler(options: {
  dbPath: string;
  schedule: BackupSchedule;
  now?: () => Date;
  setTimer?: SetTimer;
}): Promise<BackupScheduler> {
  const { dbPath, schedule } = options;
  const now = options.now ?? (() => new Date());
  const setTimer = options.setTimer ?? unrefTimer;
  const intervalMs = schedule.intervalHours * HOUR_MS;

  let cancel: (() => void) | null = null;
  let running: Promise<void> | null = null;
  let stopped = false;

  function arm(delayMs: number): void {
    if (stopped) return;
    cancel = setTimer(() => {
      cancel = null;
      running = runBackup().finally(() => {
        running = null;
        arm(intervalMs);
      });
    }, delayMs);
  }

  async function runBackup(): Promise<void> {
    log.info("backup_started", { dir: schedule.dir });
    const startedAt = performance.now();
    let generation: string;
    try {
      const manifest = await createOnlineBackup({
        outputDir: schedule.dir,
        databases: [dbPath],
        now,
      });
      generation = manifest.generation;
      log.info("backup_succeeded", {
        generation,
        bytes: manifest.databases.reduce((sum, db) => sum + db.bytes, 0),
        durationMs: Math.round(performance.now() - startedAt),
      });
    } catch (error) {
      log.error("backup_failed", { err: errorMessage(error) });
      return;
    }
    try {
      const deleted = await pruneGenerations(schedule.dir, schedule.keep);
      if (deleted.length > 0) {
        log.info("backup_pruned", { deleted, keep: schedule.keep });
      }
    } catch (error) {
      log.error("backup_prune_failed", { generation, err: errorMessage(error) });
    }
  }

  const firstDelayMs = await firstRunDelay();
  log.info("backup_scheduler_started", {
    dir: schedule.dir,
    intervalHours: schedule.intervalHours,
    keep: schedule.keep,
    firstRunInMs: firstDelayMs,
  });
  arm(firstDelayMs);

  async function firstRunDelay(): Promise<number> {
    let createdAtMs: number | null = null;
    try {
      const pointer = await readBackupPointer(schedule.dir);
      createdAtMs = pointer ? Date.parse(pointer.createdAt) : null;
    } catch (error) {
      // An unreadable pointer is replaced by the next successful backup.
      log.warn("backup_pointer_unreadable", { err: errorMessage(error) });
    }
    if (createdAtMs === null) return STARTUP_DELAY_MS;
    const dueInMs = createdAtMs + intervalMs - now().getTime();
    return Math.min(intervalMs, Math.max(STARTUP_DELAY_MS, dueInMs));
  }

  return {
    async stop() {
      stopped = true;
      cancel?.();
      cancel = null;
      await running;
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
