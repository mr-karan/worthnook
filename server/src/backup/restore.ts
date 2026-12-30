import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  copyFile,
  link,
  lstat,
  readFile,
  rename,
  unlink,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { Database } from "bun:sqlite";

import {
  MANIFEST_NAME,
  isMissing,
  removeIfPresent,
  syncPath,
} from "./online_backup.ts";
import { ledgerIsHeld } from "./running.ts";

export interface RestoreOptions {
  /** A generation directory: it holds `manifest.json` and the snapshot. */
  from: string;
  to: string;
  /** Replace an existing database; the old file, WAL and SHM move aside and are deleted only after the restore is verified. */
  force: boolean;
}

/** The filesystem steps a forced restore takes forward, so a test can fail one. */
export interface RestoreIo {
  rename(from: string, to: string): Promise<void>;
}

export interface RestoreResult {
  generation: string;
  database: string;
  bytes: number;
  sha256: string;
}

/** Checks size, SHA-256 and integrity_check on the staged bytes so the landed file is the verified file; `to` is untouched until all pass. */
export async function restoreGeneration(
  options: RestoreOptions,
  io: RestoreIo = { rename },
): Promise<RestoreResult> {
  const from = resolve(options.from);
  const to = resolve(options.to);
  if (ledgerIsHeld(to)) {
    throw new Error("Worthnook is running. Stop it first with `docker compose stop`, then run the restore again.");
  }
  const manifest = await readManifest(from);
  // A forced restore moves and later deletes existing paths, so only regular files are touched: a --to naming a directory or symlink is refused first.
  for (const path of [to, `${to}-wal`, `${to}-shm`]) {
    const entry = await entryAt(path);
    if (entry === null) continue;
    if (!options.force) throw new Error(`${path} already exists; pass --force to replace it`);
    if (!entry.isFile()) {
      throw new Error(`${path} is not a regular file; restore replaces only a database file and its sidecars`);
    }
  }

  const tempPath = join(
    dirname(to),
    `.${basename(to)}.restore.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await copyFile(join(from, manifest.database.destination), tempPath);
    await chmod(tempPath, 0o600);
    const contents = await readFile(tempPath);
    const sha256 = createHash("sha256").update(contents).digest("hex");
    if (contents.byteLength !== manifest.database.bytes) {
      throw new Error(
        `Snapshot is ${contents.byteLength} bytes; the manifest says ${manifest.database.bytes}`,
      );
    }
    if (sha256 !== manifest.database.sha256) {
      throw new Error(`Snapshot SHA-256 ${sha256} does not match the manifest`);
    }
    checkIntegrity(tempPath);
    const staged = new Database(tempPath);
    try {
      const has = (table: string) => staged.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      const paused = ["api_tokens", "expense_tokens", "apps"].flatMap(table => has(table)
        ? staged.query<{ id: string }, []>(`UPDATE ${table} SET paused = 1 WHERE paused = 0 RETURNING id`).all().map(row => row.id) : []);
      // Settings says why they are paused. A token still paused from an earlier restore keeps its reason.
      if (paused.length && has("server_settings")) {
        const earlier = staged.query<{ value: string }, []>("SELECT value FROM server_settings WHERE name = 'restored'").get();
        const before: string[] = earlier ? JSON.parse(earlier.value).paused : [];
        staged.query("INSERT OR REPLACE INTO server_settings (name, value) VALUES ('restored', ?)").run(JSON.stringify({ paused: [...before, ...paused] }));
      }
      // A second copy must not notify people's phones. Each phone adds itself again when the app is next opened there.
      if (has("server_settings")) staged.run("UPDATE server_settings SET value = json_set(value, '$.devices', json('[]')) WHERE name = 'push'");
      staged.run("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      staged.close();
    }
    checkIntegrity(tempPath);
    const restored = await readFile(tempPath);
    const restoredHash = createHash("sha256").update(restored).digest("hex");
    await syncPath(tempPath);

    if (options.force) {
      await replaceDestination(tempPath, to, io, async (landed) => {
        const bytes = await readFile(landed);
        if (createHash("sha256").update(bytes).digest("hex") !== restoredHash) {
          throw new Error(`${landed} does not hold the verified snapshot after the rename`);
        }
      });
    } else {
      await link(tempPath, to);
      await unlink(tempPath);
    }
    await syncPath(dirname(to));
    return {
      generation: manifest.generation,
      database: manifest.database.destination,
      bytes: restored.byteLength,
      sha256: restoredHash,
    };
  } finally {
    await removeIfPresent(tempPath);
    await removeIfPresent(`${tempPath}-wal`);
    await removeIfPresent(`${tempPath}-shm`);
  }
}

/** Old db, WAL and SHM move aside together (a restored file beside an old WAL would replay its pages) and are removed only after `verify`. */
async function replaceDestination(
  staged: string,
  to: string,
  io: RestoreIo,
  verify: (landed: string) => Promise<void>,
): Promise<void> {
  const stamp = `${new Date().toISOString().replaceAll(/[:.]/g, "-")}.${process.pid}`;
  const aside = join(dirname(to), `.${basename(to)}.pre-restore-${stamp}`);
  const moved: Array<{ path: string; aside: string }> = [];
  let landed = false;
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      const path = `${to}${suffix}`;
      if ((await entryAt(path)) === null) continue;
      await io.rename(path, `${aside}${suffix}`);
      moved.push({ path, aside: `${aside}${suffix}` });
    }
    await syncPath(dirname(to));
    await io.rename(staged, to);
    landed = true;
    await syncPath(dirname(to));
    await verify(to);
  } catch (error) {
    if (landed) await rename(to, staged);
    for (const entry of moved.reverse()) await rename(entry.aside, entry.path);
    await syncPath(dirname(to));
    throw error;
  }
  // Plain unlink: the set holds only regular files checked above; a path that changed since fails loudly.
  for (const entry of moved) await unlink(entry.aside);
  await syncPath(dirname(to));
}

async function readManifest(from: string): Promise<{
  generation: string;
  database: { destination: string; bytes: number; sha256: string };
}> {
  const path = join(from, MANIFEST_NAME);
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("formatVersion" in parsed) ||
    parsed.formatVersion !== 1 ||
    !("generation" in parsed) ||
    typeof parsed.generation !== "string" ||
    !("databases" in parsed) ||
    !Array.isArray(parsed.databases)
  ) {
    throw new Error(`${path} is not a format 1 backup manifest`);
  }
  if (parsed.databases.length !== 1) {
    throw new Error(
      `${path} lists ${parsed.databases.length} databases; restore takes a generation with exactly one`,
    );
  }
  const entry: unknown = parsed.databases[0];
  if (
    !entry ||
    typeof entry !== "object" ||
    !("destination" in entry) ||
    typeof entry.destination !== "string" ||
    !("bytes" in entry) ||
    typeof entry.bytes !== "number" ||
    !("sha256" in entry) ||
    typeof entry.sha256 !== "string" ||
    !("integrity" in entry) ||
    entry.integrity !== "ok"
  ) {
    throw new Error(`${path} has a malformed database entry`);
  }
  // The manifest names a file inside its own generation, never a path.
  if (
    entry.destination !== basename(entry.destination) ||
    entry.destination === ".." ||
    entry.destination === MANIFEST_NAME
  ) {
    throw new Error(`${path} names an invalid snapshot file`);
  }
  return {
    generation: parsed.generation,
    database: {
      destination: entry.destination,
      bytes: entry.bytes,
      sha256: entry.sha256,
    },
  };
}

function checkIntegrity(path: string): void {
  const snapshot = new Database(path, { readonly: true });
  try {
    const result = snapshot.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()?.integrity_check;
    if (result !== "ok") {
      throw new Error(`Snapshot integrity check failed: ${String(result)}`);
    }
  } finally {
    snapshot.close();
  }
}

async function entryAt(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}
