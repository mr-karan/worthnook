import { describe, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";

interface Health {
  status: string;
  version: string;
  revision: string;
  db: boolean;
}

function appWith(overrides: { dbFails?: boolean; backupFails?: boolean }) {
  const db = {
    run: () => {
      if (overrides.dbFails) throw new Error("database is gone");
      return undefined;
    },
  } as unknown as Db;
  return createApp({
    db,
    backupStatus: { failure: overrides.backupFails ? { at: 1, reason: "Worthnook can't write to /backup." } : null },
    config: {
      version: "0.1.0",
      revision: "9c1f4c7a2b6e",
      requireAuth: true,
      trustProxy: false,
      ai: { enabled: false },
      rateLimit: { aiPerMinute: 0 },
    } as unknown as AppConfig,
  });
}

async function health(app: ReturnType<typeof appWith>): Promise<Health> {
  const response = await app.request("/api/v1/health");
  expect(response.status).toBe(200);
  return (await response.json()) as Health;
}

describe("/api/v1/health build identity", () => {
  test("names the release and the build, and is readable without signing in", async () => {
    const body = await health(appWith({}));
    expect(body).toEqual({
      status: "ok",
      version: "0.1.0",
      revision: "9c1f4c7a2b6e",
      db: true,
    });
  });

  test("failing backups show, without saying where or why to a stranger", async () => {
    expect(await health(appWith({ backupFails: true }))).toEqual({ status: "ok", version: "0.1.0", revision: "9c1f4c7a2b6e", db: true, backups: "failed" });
  });

  test("a database that cannot be read is degraded, and says so", async () => {
    const body = await health(appWith({ dbFails: true }));
    expect(body.status).toBe("degraded");
    expect(body.db).toBe(false);
    expect(body.revision).toBe("9c1f4c7a2b6e");
  });
});
