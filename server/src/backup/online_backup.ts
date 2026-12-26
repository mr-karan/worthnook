import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  chown,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import { Database } from "bun:sqlite";

export interface BackupOptions {
  outputDir: string;
  databases?: string[];
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

export interface BackupManifestEntry {
  source: string;
  destination: string;
  bytes: number;
  sha256: string;
  integrity: "ok";
}

export interface BackupManifest {
  formatVersion: 1;
  generation: string;
  createdAt: string;
  databases: BackupManifestEntry[];
}

export interface BackupPointer {
  formatVersion: 1;
  generation: string;
  createdAt: string;
}

interface PlannedBackup {
  sourcePath: string;
  name: string;
  destinationPath: string;
}

interface FileOwner {
  uid: number;
  gid: number;
}

export const MANIFEST_NAME = "manifest.json";
export const POINTER_NAME = "current.json";
const LOCK_NAME = ".worthnook-backup.lock";
export const GENERATIONS_DIR = "generations";
/** Retention deletes only names that match it, so a directory a person put there by hand is never touched. */
export const GENERATION_NAME_PATTERN =
  /^\d{8}T\d{9}Z-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function createOnlineBackup(
  options: BackupOptions,
): Promise<BackupManifest> {
  if (!options.outputDir?.trim())
    throw new Error("--output-dir PATH is required");

  const env = options.env ?? process.env;
  const dataDir = env.WORTHNOOK_DATA_DIR?.trim() || "/data";
  const canonicalDb = join(dataDir, "worthnook.db");
  const required = options.databases?.length
    ? options.databases
    : [env.WORTHNOOK_DB_PATH?.trim() || canonicalDb];
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const canonicalOutputDir = await realpath(outputDir);
  const outputStat = await stat(canonicalOutputDir);
  const owner = privateFileOwner(outputStat, process.geteuid?.());
  const lockPath = join(canonicalOutputDir, LOCK_NAME);
  const lock = await acquireBackupLock(lockPath, owner);
  let tempGenerationDir: string | null = null;
  let publishedGeneration = false;
  try {
    const createdAt = (options.now?.() ?? new Date()).toISOString();
    const generation = generationName(createdAt);
    const generationsDir = join(canonicalOutputDir, GENERATIONS_DIR);
    await mkdir(generationsDir, { recursive: true, mode: 0o700 });
    await makePrivateDirectory(generationsDir, owner);
    tempGenerationDir = join(generationsDir, `.${generation}.tmp`);
    const finalGenerationDir = join(generationsDir, generation);
    await mkdir(tempGenerationDir, { mode: 0o700 });
    await makePrivateDirectory(tempGenerationDir, owner);
    const plans = await planBackups(required, tempGenerationDir);
    // One bad source fails the whole generation, which is only published once complete.
    const databases: BackupManifestEntry[] = [];
    for (const plan of plans) databases.push(await snapshotDatabase(plan, owner));

    const manifest: BackupManifest = {
      formatVersion: 1,
      generation,
      createdAt,
      databases,
    };
    const manifestPath = join(tempGenerationDir, MANIFEST_NAME);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await makePrivate(manifestPath, owner);
    await syncPath(manifestPath);
    await syncPath(tempGenerationDir);

    // The generation is immutable once this rename succeeds; a crash before the pointer update leaves an unreferenced generation and the old pointer valid.
    await rename(tempGenerationDir, finalGenerationDir);
    publishedGeneration = true;
    await syncPath(generationsDir);

    const pointer: BackupPointer = { formatVersion: 1, generation, createdAt };
    const pointerTempPath = join(
      canonicalOutputDir,
      `.${POINTER_NAME}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      await writeFile(
        pointerTempPath,
        `${JSON.stringify(pointer, null, 2)}\n`,
        {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        },
      );
      await makePrivate(pointerTempPath, owner);
      await syncPath(pointerTempPath);
      await rename(pointerTempPath, join(canonicalOutputDir, POINTER_NAME));
      await syncPath(canonicalOutputDir);
    } catch (error) {
      await removeIfPresent(pointerTempPath);
      throw error;
    }
    return manifest;
  } catch (error) {
    if (!publishedGeneration && tempGenerationDir) {
      await rm(tempGenerationDir, { recursive: true, force: true });
    }
    throw error;
  } finally {
    try {
      await lock.close();
    } finally {
      await removeIfPresent(lockPath);
    }
  }
}

/** The published pointer, or null when no backup has been published yet. */
export async function readBackupPointer(
  outputDir: string,
): Promise<BackupPointer | null> {
  let raw: string;
  try {
    raw = await readFile(join(outputDir, POINTER_NAME), "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("formatVersion" in parsed) ||
    parsed.formatVersion !== 1 ||
    !("generation" in parsed) ||
    typeof parsed.generation !== "string" ||
    !GENERATION_NAME_PATTERN.test(parsed.generation) ||
    !("createdAt" in parsed) ||
    typeof parsed.createdAt !== "string" ||
    Number.isNaN(Date.parse(parsed.createdAt))
  ) {
    throw new Error(`${POINTER_NAME} in ${outputDir} is malformed`);
  }
  return {
    formatVersion: 1,
    generation: parsed.generation,
    createdAt: parsed.createdAt,
  };
}

async function planBackups(
  required: string[],
  outputDir: string,
): Promise<PlannedBackup[]> {
  const names = new Set<string>();
  const plans: PlannedBackup[] = [];

  for (const requested of required) {
    if (!requested?.trim())
      throw new Error("Database paths must not be empty");
    const sourcePath = resolve(requested);
    const name = basename(sourcePath);
    if (name === MANIFEST_NAME) {
      throw new Error(
        `Database basename ${JSON.stringify(name)} conflicts with the manifest`,
      );
    }
    if (names.has(name)) {
      throw new Error(`Duplicate backup destination basename: ${name}`);
    }
    names.add(name);

    let sourceStat;
    try {
      sourceStat = await stat(sourcePath);
    } catch (error) {
      throw new Error(`Database does not exist: ${sourcePath}`, {
        cause: error,
      });
    }
    if (!sourceStat.isFile())
      throw new Error(`Database is not a regular file: ${sourcePath}`);

    plans.push({
      sourcePath: await realpath(sourcePath),
      name,
      destinationPath: join(outputDir, name),
    });
  }
  return plans;
}

async function snapshotDatabase(
  { sourcePath, name, destinationPath }: PlannedBackup,
  owner: FileOwner | null,
): Promise<BackupManifestEntry> {
  try {
    // VACUUM INTO copies one read transaction's view, WAL included, into a standalone database. The path is a bound parameter, never SQL text.
    const source = new Database(sourcePath, { readonly: true });
    try {
      source.run("VACUUM INTO ?", [destinationPath]);
    } finally {
      source.close();
    }
    await makePrivate(destinationPath, owner);
    await syncPath(destinationPath);
  } catch (error) {
    throw new Error(`Could not back up ${name}: ${message(error)}`, { cause: error });
  }

  try {
    const snapshot = new Database(destinationPath, { readonly: true });
    try {
      const results = snapshot
        .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
        .all()
        .map((row) => row.integrity_check);
      if (results.length !== 1 || results[0]?.toLowerCase() !== "ok") {
        throw new Error(results.join("; ") || "no result returned");
      }
    } finally {
      snapshot.close();
    }
  } catch (error) {
    throw new Error(`Integrity check failed for ${name}: ${message(error)}`, { cause: error });
  }
  await Promise.all([`${destinationPath}-wal`, `${destinationPath}-shm`].map(removeIfPresent));

  const contents = await readFile(destinationPath);
  return {
    source: name,
    destination: name,
    bytes: contents.byteLength,
    sha256: createHash("sha256").update(contents).digest("hex"),
    integrity: "ok",
  };
}

/** Root-run Compose tools publish files as the bind directory owner. */
export function privateFileOwner(
  outputDirectory: { uid: number; gid: number },
  effectiveUid: number | undefined = process.geteuid?.(),
): FileOwner | null {
  return effectiveUid === 0
    ? { uid: outputDirectory.uid, gid: outputDirectory.gid }
    : null;
}

async function makePrivate(
  path: string,
  owner: FileOwner | null,
): Promise<void> {
  if (owner) await chown(path, owner.uid, owner.gid);
  await chmod(path, 0o600);
}

async function makePrivateDirectory(
  path: string,
  owner: FileOwner | null,
): Promise<void> {
  if (owner) await chown(path, owner.uid, owner.gid);
  await chmod(path, 0o700);
}

export async function syncPath(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function acquireBackupLock(path: string, owner: FileOwner | null) {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(path, "wx", 0o600);
    await handle.writeFile(
      `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`,
    );
    await handle.sync();
    await makePrivate(path, owner);
    return handle;
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => undefined);
      await removeIfPresent(path).catch(() => undefined);
    }
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "EEXIST"
    ) {
      throw new Error(
        `Another backup is running, or a stale lock exists at ${path}`,
      );
    }
    throw error;
  }
}

function generationName(createdAt: string): string {
  const timestamp = createdAt.replace(/[-:.]/g, "");
  return `${timestamp}-${randomUUID()}`;
}

export async function removeIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

export function isMissing(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ENOENT",
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
