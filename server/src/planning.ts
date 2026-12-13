import { z } from "zod";
import { isBudgetMonth } from "./time.ts";

const categoryId = z.string().min(1).max(128);
const amount = z.int().positive();
const source = categoryId.nullable().optional().describe("Omit for suggested funding, null for Ready to Assign, or select a source category.");
const assignment = z.strictObject({ categoryId, assignedCents: z.int().describe("New total for the month, not a delta.") });
const scenario = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("payday") }),
  z.strictObject({ kind: z.literal("purchase"), categoryId, amountCents: amount,
    months: z.int().min(1).max(12).optional().describe("Reserve this many payments up front. Defaults to one."), fromCategoryId: source }),
  z.strictObject({ kind: z.literal("cover"), categoryId, amountCents: amount.optional(), fromCategoryId: source }),
  z.strictObject({ kind: z.literal("assign"), assignments: z.array(assignment).min(1).max(500) }),
]);
export const previewInput = z.strictObject({
  month: z.string().refine(isBudgetMonth, "Enter a valid budget month.").describe("Budget month, YYYY-MM"),
  scenario,
});
export const applyInput = previewInput.extend({ revision: z.string().regex(/^[0-9a-f]{64}$/) });
const optionName = z.string().trim().min(1).max(48);
export const compareInput = z.strictObject({
  month: previewInput.shape.month,
  options: z.array(z.strictObject({ name: optionName, scenario })).min(2).max(3)
    .refine(options => new Set(options.map(o => o.name.toLowerCase())).size === options.length, "Use distinct option names."),
});
export const planPreview = applyInput.extend({
  purchaseTotalCents: z.int().positive().optional(),
  readyBeforeCents: z.int(), readyAfterCents: z.int(), shortCents: z.int().nonnegative(),
  changes: z.array(assignment.extend({
    categoryName: z.string(), previousAssignedCents: z.int(), beforeCents: z.int(),
    afterCents: z.int().describe("Available after assignments and any hypothetical purchase. Applying never books that purchase."),
    reason: z.enum(["bill", "overspent", "target", "average", "move", "custom"]),
    goalDelayDays: z.int().nullable().describe("Estimated days later at the same monthly pace. Negative means earlier."),
    monthlyPaceCents: z.int().nullable(),
  })),
  warnings: z.array(z.string()), canApply: z.boolean(), reviewPath: z.string(),
});

export const comparisonResult = z.strictObject({
  month: previewInput.shape.month, reviewPath: z.string(),
  options: z.array(z.strictObject({ name: optionName, preview: planPreview })),
});

export type CompareInput = z.infer<typeof compareInput>;
export type Comparison = z.infer<typeof comparisonResult>;
export type PreviewInput = z.infer<typeof previewInput>;
export type ApplyInput = z.infer<typeof applyInput>;
export type PlanPreview = z.infer<typeof planPreview>;
export type PlanChange = PlanPreview["changes"][number];
export type Scenario = PreviewInput["scenario"];
