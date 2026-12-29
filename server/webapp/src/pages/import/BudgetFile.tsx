import { fmtExact } from "@/lib/money";
import { monthTitle } from "@/lib/dates";
import { ExpandableList } from "./ExpandableList";
import type { ImportPreviewReport, PlanComparison } from "./types";

const WITHOUT_PLAN = {
  tracking: "Assigned amounts stay in Actual, because this is a tracking budget.",
  ledger_in_use: "Assigned amounts stay in Actual, because this ledger already has accounts or amounts. Entries still come in.",
  month_start: "Assigned amounts stay in Actual, because your month here doesn't start on the 1st. To bring them in, set it to the 1st in Settings before you import.",
  none: null,
};

/** What an Actual export holds that Worthnook leaves behind. */
export function StaysInActual({ preview }: { preview: ImportPreviewReport }) {
  const { offBudget = [], schedules = 0, rules = 0, withoutPlan } = preview;
  const plan = withoutPlan && WITHOUT_PLAN[withoutPlan];
  const counts = [schedules && `${schedules.toLocaleString()} ${schedules === 1 ? "schedule" : "schedules"}`,
    rules && `${rules.toLocaleString()} ${rules === 1 ? "rule" : "rules"}`].filter(Boolean).join(" and ");
  if (!plan && !offBudget.length && !counts) return null;
  return (
    <section aria-labelledby="stays-heading" className="flex flex-col gap-2 border-t pt-4 text-sm">
      <h3 id="stays-heading" className="font-semibold">What stays in Actual</h3>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-muted-foreground">
        {plan && <li>{plan}</li>}
        {offBudget.length > 0 && (
          <li className="wrap-anywhere">
            {offBudget.length === 1 ? "The off-budget account " : "The off-budget accounts "}
            {new Intl.ListFormat("en").format(offBudget.map(a => a.name))}. Money moved there comes in as an ordinary entry.
          </li>
        )}
        {counts && <li>{counts}.</li>}
      </ul>
    </section>
  );
}

function causes(plan: PlanComparison) {
  return [
    { cents: plan.cardDebtCents, text: "Money owed on cards. Actual takes it out of To Budget. Here it stays in Ready to Assign until you assign it to a card's payment category." },
    { cents: plan.categoriesCents, text: "Categories with a different amount available, listed below." },
    { cents: plan.withoutCategoryCents, text: "Entries without a category. Actual leaves them out of To Budget." },
    { cents: plan.heldCents, text: "Money held for next month in Actual. Here it stays in Ready to Assign." },
    { cents: plan.laterMonthsCents, text: "Money assigned to later months. Here it is already taken out of Ready to Assign." },
    { cents: plan.leftOutCents, text: "Accounts and entries you left out." },
    { cents: plan.unexplainedCents, text: "Difference not explained." },
  ].filter(cause => cause.cents !== 0);
}

const signed = (cents: number) => (cents > 0 ? "+" : "") + fmtExact(cents);
const monthName = (month: string) => monthTitle(new Date(`${month}-15T12:00`));

/** Both apps' figures side by side, so a difference doesn't look like a mistake later. */
export function PlanFigures({ plan, addedMonth }: { plan: PlanComparison; addedMonth?: string | null }) {
  const why = causes(plan), difference = plan.readyCents - plan.actualReadyCents;
  return (
    <section aria-labelledby="plan-figures-heading" className="flex flex-col gap-3 text-sm">
      <h3 id="plan-figures-heading" className="font-semibold">Your plan in {monthName(plan.month)}</h3>
      <dl className="grid grid-cols-2 divide-x rounded-xl border bg-card">
        <div className="flex flex-col gap-1 p-3">
          <dt className="text-muted-foreground">To Budget in Actual</dt>
          <dd className="font-semibold tabular-nums">{fmtExact(plan.actualReadyCents)}</dd>
        </div>
        <div className="flex flex-col gap-1 p-3">
          <dt className="text-muted-foreground">Ready to Assign in Worthnook</dt>
          <dd className="font-semibold tabular-nums">{fmtExact(plan.readyCents)}</dd>
        </div>
      </dl>
      {why.length > 0 && (
        <dl aria-label="What makes the difference" className="divide-y rounded-xl border bg-card">
          {why.map(({ cents, text }) => (
            <div key={text} className="flex items-baseline justify-between gap-4 p-3">
              <dt className="text-muted-foreground">{text}</dt>
              <dd className="whitespace-nowrap tabular-nums">{signed(cents)}</dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-4 p-3 font-semibold">
            <dt>Difference</dt>
            <dd className="whitespace-nowrap tabular-nums">{difference ? signed(difference) : fmtExact(0)}</dd>
          </div>
        </dl>
      )}
      {plan.categories.length === 0 ? (
        <p className="text-muted-foreground">Every category has the same amount available as in Actual.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground">
            These categories have a different amount available. In Actual, overspending can carry over. Here it starts the next month at zero, and Ready to Assign covers it. Entries you left out or filed elsewhere also change a category.
          </p>
          <ExpandableList
            items={plan.categories}
            limit={5}
            keyOf={c => c.name}
            renderItem={c => (
              <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border p-3">
                <span className="font-medium wrap-anywhere">{c.name}</span>
                <span className="tabular-nums">{fmtExact(c.actualCents)} in Actual, {fmtExact(c.cents)} here</span>
              </div>
            )}
          />
        </div>
      )}
      {addedMonth && (
        <p className="text-muted-foreground">
          Your entries start before your first assigned amount. The import adds an assigned amount of {fmtExact(0)} in {monthName(addedMonth)}, so what those months left in each category isn't lost.
        </p>
      )}
    </section>
  );
}
