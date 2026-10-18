import { useSearchParams } from "react-router";

import { useOverview } from "@/api/overview";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { useSignedIn } from "@/hooks/useSession";
import { CardCycles } from "./insights/CardCycles";
import { MerchantConcentration } from "./insights/MerchantConcentration";
import { RecurringTimeline } from "./insights/RecurringTimeline";
import { PeriodNavigation } from "./overview/PeriodNavigation";

/** Insights reports have no view of payees or due dates, so these keep their own page. */
export function BillsPage() {
  const connected = useSignedIn();
  const [params] = useSearchParams();
  const asOf = params.get("asOf") ?? undefined;
  const query = useOverview(asOf, connected);
  const period = query.data?.period;
  return <>
    <PageHeader title="Overview" workflow="overview" />
    <PeriodNavigation period={period} />
    {query.isError ? <ErrorState title="Could not load this period." message={query.error.message} onRetry={() => void query.refetch()} /> : null}
    {query.isLoading ? <Skeleton className="h-96 w-full" /> : period ? (
      <section className="flex flex-col gap-6" aria-label="Bills and payees">
        <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
          <RecurringTimeline period={period} />
          <CardCycles period={period} />
        </div>
        <MerchantConcentration period={period} />
      </section>
    ) : null}
  </>;
}
