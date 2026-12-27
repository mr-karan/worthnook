import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { savedReports } from "../db/schema.ts";
import { readReport, reportFilters, requireFreeName, requireReport, requireReportFilters } from "../reports/saved.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { createdJson, nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

const createSchema = z.strictObject({ name: nameField, filters: reportFilters });
const patchSchema = z.strictObject({ name: nameField.optional(), filters: reportFilters.optional().describe("Replaces every filter") });

export const savedReportsRouter = new Hono<AppEnv>();

operation(savedReportsRouter, "GET", "/", "list_saved_reports",
  "List saved spending reports with the current total of each and the first and last day it covers now. The total is null when a filter in the report is gone.", null, (c) => {
  const db = c.get("db");
  const reports = db.select().from(savedReports).all().sort((a, b) => a.name.localeCompare(b.name, "en"));
  return c.json({ reports: reports.map((row) => {
    const { report, gone, totals } = readReport(db, row);
    return { ...report, gone, spendingCents: totals?.spendingCents ?? null, count: totals?.count ?? null, startDate: totals?.startDate ?? null, endDate: totals?.endDate ?? null };
  }) });
});

operation(savedReportsRouter, "GET", "/:id", "read_saved_report",
  "Read a saved report: total spending less refunds, by category, payee and day or month, and the largest purchases. totals is null when gone lists a deleted account or category, or a payee or tag no transaction has.",
  null, (c) => c.json(readReport(c.get("db"), requireReport(c.get("db"), c.req.param("id")))));

operation(savedReportsRouter, "POST", "/", "create_saved_report",
  "Save a name for a set of transaction search filters. It reports spending, and always reads the ledger as it is.", createSchema, (c, input) => {
  const db = c.get("db");
  const at = nowMs();
  const row = { id: newId(), ...input, createdAt: at, updatedAt: at };
  recordCommand(db, (tx) => {
    requireFreeName(tx, row.name);
    requireReportFilters(tx, row.filters);
    tx.insert(savedReports).values(row).run();
  });
  return createdJson(c, `/api/v1/reports/saved/${row.id}`, { report: row });
});

operation(savedReportsRouter, "PATCH", "/:id", "update_saved_report",
  "Rename a saved report or replace its filters.", patchSchema, (c, patch) => {
  const db = c.get("db");
  const id = c.req.param("id");
  return c.json({ report: recordCommand(db, (tx) => {
    const existing = requireReport(tx, id);
    if (patch.name !== undefined) requireFreeName(tx, patch.name, id);
    if (patch.filters) requireReportFilters(tx, patch.filters);
    const next = { ...existing, ...patch };
    if (JSON.stringify([next.name, next.filters]) === JSON.stringify([existing.name, existing.filters])) return existing;
    next.updatedAt = nowMs();
    tx.update(savedReports).set(next).where(eq(savedReports.id, id)).run();
    return next;
  }) });
});

operation(savedReportsRouter, "DELETE", "/:id", "delete_saved_report",
  "Delete a saved report. No transaction changes.", null, (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  requireReport(db, id);
  recordCommand(db, (tx) => { tx.delete(savedReports).where(eq(savedReports.id, id)).run(); });
  return c.json({ deleted: true, id });
});
