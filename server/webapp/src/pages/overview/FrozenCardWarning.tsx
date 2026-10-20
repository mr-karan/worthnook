import { Link } from "react-router";
import { Snowflake } from "lucide-react";

import { useCardCycles } from "@/api/reports_card_cycles";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { fmtCents } from "@/lib/money";
import { formatRegisterDate } from "@/pages/transactions/filters";
import { activityEvidenceUrl } from "./evidence";

function chargesUrl(accountId: string, since: string, asOf: string): string {
  const params = new URLSearchParams(activityEvidenceUrl({ startDate: since, endDate: asOf }).split("?")[1]);
  params.set("accounts", accountId);
  return `/transactions?${params}`;
}

/** A frozen card that takes a new charge: someone still uses it, or a subscription still bills it. */
export function FrozenCardWarning({ enabled }: { enabled: boolean }) {
  const query = useCardCycles(undefined, enabled);
  const charged = (query.data?.frozen ?? []).filter((card) => card.newCharges.count > 0);
  if (!query.data || charged.length === 0) return null;
  const asOf = query.data.asOf;
  return (
    <Alert variant="warning" role="status">
      <Snowflake aria-hidden />
      <AlertTitle>{charged.length === 1 ? "A frozen card has new charges" : "Frozen cards have new charges"}</AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-1">
          {charged.map((card) => (
            <li key={card.accountId}>
              {card.name}: {card.newCharges.count} {card.newCharges.count === 1 ? "charge" : "charges"},{" "}
              <strong className="tabular-nums">{fmtCents(card.newCharges.cents)}</strong>, since{" "}
              {formatRegisterDate(card.since)}.{" "}
              <Link to={chargesUrl(card.accountId, card.since, asOf)} className="underline underline-offset-4">
                Show charges
              </Link>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
