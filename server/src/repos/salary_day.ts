import { eq } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { settings } from "../db/schema.ts";
import { SETTINGS_ID } from "../ledger/currency.ts";

export function salaryDay(db: Db): number {
  return db.select({ salaryDay: settings.salaryDay })
    .from(settings)
    .where(eq(settings.id, SETTINGS_ID))
    .get()?.salaryDay ?? 1;
}
