import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { pruneGenerations } from "./retention.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function workspace(): Promise<{ root: string; outputDir: string; generationsDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "worthnook-retention-test-"));
  roots.push(root);
  const outputDir = join(root, "backups");
  const generationsDir = join(outputDir, "generations");
  await mkdir(generationsDir, { recursive: true });
  return { root, outputDir, generationsDir };
}

/** Generation names in the exact shape `createOnlineBackup` writes, oldest first. */
function generationNames(count: number): string[] {
  return Array.from(
    { length: count },
    (_, day) => `202607${String(day + 1).padStart(2, "0")}T020000000Z-${randomUUID()}`,
  );
}

async function makeGeneration(generationsDir: string, name: string): Promise<void> {
  await mkdir(join(generationsDir, name));
  await writeFile(join(generationsDir, name, "worthnook.db"), name);
}

async function pointAt(outputDir: string, generation: string): Promise<void> {
  await writeFile(
    join(outputDir, "current.json"),
    JSON.stringify({ formatVersion: 1, generation, createdAt: "2026-07-01T02:00:00.000Z" }),
  );
}

describe("backup retention", () => {
  test("deletes the oldest generations beyond keep", async () => {
    const { outputDir, generationsDir } = await workspace();
    const names = generationNames(5);
    for (const name of names) await makeGeneration(generationsDir, name);
    await pointAt(outputDir, names[4] ?? "");

    expect(await pruneGenerations(outputDir, 3)).toEqual(names.slice(0, 2));
    expect((await readdir(generationsDir)).sort()).toEqual(names.slice(2));
    expect(await pruneGenerations(outputDir, 3)).toEqual([]);
  });

  test("never deletes the generation current.json points to", async () => {
    const { outputDir, generationsDir } = await workspace();
    const names = generationNames(4);
    for (const name of names) await makeGeneration(generationsDir, name);
    const oldest = names[0] ?? "";
    await pointAt(outputDir, oldest);

    expect(await pruneGenerations(outputDir, 1)).toEqual(names.slice(1, 3));
    expect((await readdir(generationsDir)).sort()).toEqual([oldest, names[3]]);
  });

  test("leaves anything that is not a real generation directory alone", async () => {
    const { root, outputDir, generationsDir } = await workspace();
    const names = generationNames(6);
    const [linked, asFile, real1, real2, real3, newest] = names;
    if (!linked || !asFile || !real1 || !real2 || !real3 || !newest) throw new Error("names");
    // A symlink named like a generation, pointing outside the backup dir.
    const outside = join(root, "precious");
    await mkdir(outside);
    await writeFile(join(outside, "ledger.db"), "keep me");
    await symlink(outside, join(generationsDir, linked));
    // A plain file named like a generation.
    await writeFile(join(generationsDir, asFile), "not a directory");
    // A hand-made directory and an in-progress temp directory.
    await mkdir(join(generationsDir, "manual-copy"));
    await mkdir(join(generationsDir, `.${real1}.tmp`));
    for (const name of [real1, real2, real3, newest]) await makeGeneration(generationsDir, name);
    await pointAt(outputDir, newest);

    expect(await pruneGenerations(outputDir, 1)).toEqual([real1, real2, real3]);
    expect((await readdir(generationsDir)).sort()).toEqual(
      [`.${real1}.tmp`, linked, asFile, newest, "manual-copy"].sort(),
    );
    expect(await readFile(join(outside, "ledger.db"), "utf8")).toBe("keep me");
  });

  test("refuses a generations directory that is a symlink", async () => {
    const { root } = await workspace();
    const outputDir = join(root, "other-backups");
    await mkdir(outputDir);
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    const [name] = generationNames(1);
    if (!name) throw new Error("names");
    await makeGeneration(elsewhere, name);
    await symlink(elsewhere, join(outputDir, "generations"));

    await expect(pruneGenerations(outputDir, 1)).rejects.toThrow("is not a directory");
    expect(await readdir(elsewhere)).toEqual([name]);
  });

  test("keep must be at least one", async () => {
    const { outputDir } = await workspace();
    await expect(pruneGenerations(outputDir, 0)).rejects.toThrow("at least 1");
  });
});
