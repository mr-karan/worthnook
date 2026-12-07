import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "vitest";

import {
  createOnlineBackup,
  privateFileOwner,
  type BackupManifest,
} from "./online_backup.ts";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function workspace(): Promise<{
  root: string;
  sourceDir: string;
  outputDir: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "worthnook-backup-test-"));
  roots.push(root);
  const sourceDir = join(root, "source");
  const outputDir = join(root, "output");
  await Promise.all([mkdir(sourceDir), mkdir(outputDir)]);
  return { root, sourceDir, outputDir };
}

function createWalDatabase(path: string): Database {
  const db = new Database(path);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA wal_autocheckpoint = 0");
  db.run("CREATE TABLE entries (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
  db.run("INSERT INTO entries (value) VALUES (?)", [
    "committed while source remains open",
  ]);
  return db;
}

async function manifestAt(outputDir: string): Promise<BackupManifest> {
  const generationDir = await currentGenerationDir(outputDir);
  return JSON.parse(
    await readFile(join(generationDir, "manifest.json"), "utf8"),
  ) as BackupManifest;
}

async function currentGenerationDir(outputDir: string): Promise<string> {
  const pointer = JSON.parse(
    await readFile(join(outputDir, "current.json"), "utf8"),
  ) as {
    generation: string;
  };
  return join(outputDir, "generations", pointer.generation);
}

describe("online SQLite backup", () => {
  test("captures committed WAL data in a consistent snapshot", async () => {
    const { sourceDir, outputDir } = await workspace();
    const sourcePath = join(sourceDir, "worthnook.db");
    const live = createWalDatabase(sourcePath);
    try {
      expect((await stat(`${sourcePath}-wal`)).size).toBeGreaterThan(0);
      await chmod(sourceDir, 0o555);
      await createOnlineBackup({
        outputDir,
        databases: [sourcePath],
        now: () => new Date("2026-07-29T10:20:30.000Z"),
      });

      const generationDir = await currentGenerationDir(outputDir);
      const snapshot = new Database(join(generationDir, "worthnook.db"), {
        readonly: true,
      });
      expect(
        snapshot.query("SELECT value FROM entries").values().map(([value]) => value),
      ).toEqual(["committed while source remains open"]);
      expect(snapshot.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
      snapshot.close();
    } finally {
      await chmod(sourceDir, 0o700);
      live.close();
    }
  });

  test("rejects duplicate destination basenames before writing snapshots", async () => {
    const { root, sourceDir, outputDir } = await workspace();
    const otherDir = join(root, "other");
    await mkdir(otherDir);
    const first = join(sourceDir, "shared.db");
    const second = join(otherDir, "shared.db");
    createWalDatabase(first).close();
    createWalDatabase(second).close();

    await expect(
      createOnlineBackup({ outputDir, databases: [first, second] }),
    ).rejects.toThrow("Duplicate backup destination basename: shared.db");
    expect(await readdir(outputDir)).toEqual(["generations"]);
  });

  test("writes an integrity-checked, checksummed manifest without absolute paths", async () => {
    const { sourceDir, outputDir } = await workspace();
    const sourcePath = join(sourceDir, "finance.db");
    createWalDatabase(sourcePath).close();
    await createOnlineBackup({
      outputDir,
      databases: [sourcePath],
      now: () => new Date("2026-07-29T10:20:30.000Z"),
    });

    const manifest = await manifestAt(outputDir);
    const generationDir = await currentGenerationDir(outputDir);
    const snapshot = await readFile(join(generationDir, "finance.db"));
    expect(manifest).toEqual({
      formatVersion: 1,
      generation: manifest.generation,
      createdAt: "2026-07-29T10:20:30.000Z",
      databases: [
        {
          source: "finance.db",
          destination: "finance.db",
          bytes: snapshot.byteLength,
          sha256: createHash("sha256").update(snapshot).digest("hex"),
          integrity: "ok",
        },
      ],
    });
    expect(manifest.generation).toMatch(/^20260729T102030000Z-[0-9a-f-]{36}$/);
    expect(JSON.stringify(manifest)).not.toContain(sourceDir);
    expect((await stat(generationDir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(generationDir, "finance.db"))).mode & 0o777).toBe(
      0o600,
    );
    expect(
      (await stat(join(generationDir, "manifest.json"))).mode & 0o777,
    ).toBe(0o600);
    expect((await stat(join(outputDir, "current.json"))).mode & 0o777).toBe(
      0o600,
    );
  });

  test("selects bind-directory ownership only for a root process", () => {
    expect(privateFileOwner({ uid: 1000, gid: 1000 }, 0)).toEqual({
      uid: 1000,
      gid: 1000,
    });
    expect(privateFileOwner({ uid: 1000, gid: 1000 }, 501)).toBeNull();
  });

  test("an exclusive output lock rejects overlapping runs", async () => {
    const { sourceDir, outputDir } = await workspace();
    const required = join(sourceDir, "worthnook.db");
    createWalDatabase(required).close();
    await writeFile(join(outputDir, ".worthnook-backup.lock"), "held\n", {
      mode: 0o600,
    });

    await expect(
      createOnlineBackup({ outputDir, databases: [required] }),
    ).rejects.toThrow("Another backup is running");
    expect(await readFile(join(outputDir, ".worthnook-backup.lock"), "utf8")).toBe(
      "held\n",
    );
  });

  test("releases the output lock when setup fails after acquisition", async () => {
    const { sourceDir, outputDir } = await workspace();
    const required = join(sourceDir, "worthnook.db");
    createWalDatabase(required).close();

    await expect(
      createOnlineBackup({
        outputDir,
        databases: [required],
        now: () => {
          throw new Error("clock failed");
        },
      }),
    ).rejects.toThrow("clock failed");
    await expect(
      stat(join(outputDir, ".worthnook-backup.lock")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("publishes neither snapshots nor a manifest when staging fails", async () => {
    const { sourceDir, outputDir } = await workspace();
    const valid = join(sourceDir, "valid.db");
    const corrupt = join(sourceDir, "corrupt.db");
    createWalDatabase(valid).close();
    await writeFile(corrupt, "not a sqlite database");
    const previous = await createOnlineBackup({
      outputDir,
      databases: [valid],
    });
    const previousPointer = await readFile(
      join(outputDir, "current.json"),
      "utf8",
    );
    await writeFile(join(outputDir, "unrelated.txt"), "leave me alone\n");

    await expect(
      createOnlineBackup({ outputDir, databases: [valid, corrupt] }),
    ).rejects.toThrow("Could not back up corrupt.db");
    expect(await readFile(join(outputDir, "current.json"), "utf8")).toBe(
      previousPointer,
    );
    expect(
      await stat(
        join(outputDir, "generations", previous.generation, "valid.db"),
      ),
    ).toBeTruthy();
    expect(await readFile(join(outputDir, "unrelated.txt"), "utf8")).toBe(
      "leave me alone\n",
    );
  });
});
