import type { OverviewResponse } from "@/api/overview";

/** Boundaries come from the server's period, so a salary cycle is the household's,
 * never the browser's. Trend sections look back from `period.endDate`. */
export interface InsightsSectionProps {
  period: OverviewResponse["period"];
}
