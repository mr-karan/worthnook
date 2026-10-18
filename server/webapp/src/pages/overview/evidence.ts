import type { DateRange } from "@/lib/dates";

export const METRIC_LABELS = {
  spending: "Net spending", gross: "Gross spending", refunds: "Refunds", income: "Income",
  transfers: "Transfers", repayments: "Debt repayments",
} as const;
export type ActivityMetric = keyof typeof METRIC_LABELS;

export function parseActivityMetric(value: string | null): ActivityMetric | undefined {
  return value && Object.hasOwn(METRIC_LABELS, value) ? value as ActivityMetric : undefined;
}

/** A refund-inclusive spending figure must never link to debit-only "spend". */
export function activityEvidenceUrl(range: DateRange, metric?: ActivityMetric, categoryId?: string | null): string {
  const params = new URLSearchParams({ range: "custom", start: range.startDate, end: range.endDate });
  if (metric) params.set("metric", metric);
  if (categoryId === null) params.set("uncat", "1");
  else if (categoryId !== undefined) params.set("category", categoryId);
  return `/transactions?${params}`;
}


export function activityRemainderUrl(range: DateRange, shownCategoryIds: Array<string | null>): string {
  const params = new URLSearchParams(activityEvidenceUrl(range, "spending").split("?")[1]);
  for (const id of shownCategoryIds) {
    if (id === null) params.set("excludeUncat", "1");
    else params.append("excludeCategory", id);
  }
  return `/transactions?${params}`;
}
