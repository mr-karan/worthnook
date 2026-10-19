import type { DateRange } from "@/lib/dates";
import { activityEvidenceUrl } from "../overview/evidence";

export function payeeSpendingUrl(range: DateRange, payeeName: string | null): string {
  const url = activityEvidenceUrl(range, "spending");
  if (payeeName === null) return url;
  return `${url}&${new URLSearchParams({ payee: payeeName })}`;
}
