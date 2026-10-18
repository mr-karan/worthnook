import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";

import {
  GENERATIONS_DIR,
  GENERATION_NAME_PATTERN,
  readBackupPointer,
} from "./online_backup.ts";

/**
 * Deletes the oldest generations so at most `keep` remain, returning the names deleted. This
 * removes data, so a candidate must be a real directory named exactly as `createOnlineBackup`
 * names one, directly in `<outputDir>/generations`. Symlinks, hand-made directories and a
 * `generations` resolving elsewhere are left alone, and so is the generation `current.json`
 * points to.
 */
export async function pruneGenerations(
  outputDir: string,
  keep: number,
): Promise<string[]> {
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error(`Backup retention must keep at least 1 generation, got ${keep}`);
  }
  const canonicalOutputDir = await realpath(outputDir);
  const generationsDir = join(canonicalOutputDir, GENERATIONS_DIR);
  if (!(await lstat(generationsDir)).isDirectory()) {
    throw new Error(`${generationsDir} is not a directory`);
  }
  if ((await realpath(generationsDir)) !== generationsDir) {
    throw new Error(`${generationsDir} resolves outside ${canonicalOutputDir}`);
  }
  const pointer = await readBackupPointer(canonicalOutputDir);

  const entries = await readdir(generationsDir, { withFileTypes: true });
  // Names start with a fixed-width UTC timestamp, so name order is age order.
  const generations = entries
    .filter((entry) => entry.isDirectory() && GENERATION_NAME_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const candidates = generations
    .slice(0, Math.max(0, generations.length - keep))
    .filter((name) => name !== pointer?.generation);

  const deleted: string[] = [];
  for (const name of candidates) {
    const path = join(generationsDir, name);
    // Re-check just before deleting: the listing is a moment old.
    const entry = await lstat(path);
    if (!entry.isDirectory() || (await realpath(path)) !== path) continue;
    await rm(path, { recursive: true });
    deleted.push(name);
  }
  return deleted;
}
