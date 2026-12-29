import { afterEach, expect, test, vi } from "vitest";

import { type Call, mockServer } from "@/test/harness";
import { BULK_UPDATE_MAX, setCategory } from "./transactions";

afterEach(() => vi.unstubAllGlobals());

test("a large selection is sent in batches that cover every row once, and one failed batch does not stop the next", async () => {
  const ids = Array.from({ length: BULK_UPDATE_MAX * 2 + 1 }, (_, i) => String(i));
  const batches: string[][] = [];
  mockServer({
    "POST /api/v1/transactions/bulk-update": ({ body }: Call) =>
      batches.push((body as { transactionIds: string[] }).transactionIds) === 2 ? Response.json({}, { status: 503 }) : {},
  });
  expect((await setCategory({ ids, categoryId: "c-food" })).failed).toEqual(ids.slice(BULK_UPDATE_MAX, BULK_UPDATE_MAX * 2));
  expect(batches.map(batch => batch.length)).toEqual([BULK_UPDATE_MAX, BULK_UPDATE_MAX, 1]);
  expect(batches.flat()).toEqual(ids);
});
