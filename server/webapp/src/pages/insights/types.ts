import type { OverviewResponse } from "@/api/overview";

/** Period bounds come from the server, so a salary cycle is the household's, never the browser's. */
export interface InsightsSectionProps {
  period: OverviewResponse["period"];
}
