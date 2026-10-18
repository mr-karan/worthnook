import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";

import { useAccounts } from "@/api/accounts";
import { useBudgetPlan } from "@/api/budget";
import { useCategories, useCategoryGroups, useCreateCategory, useCreateCategoryGroup } from "@/api/categories";
import { useHouseholdToday } from "@/api/householdToday";
import { useSignedIn } from "@/hooks/useSession";
import { createStarterPlan } from "@/lib/starterPlan";
import { isPlanUnstarted } from "@/pages/month/priority";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

// The step is derived from the ledger, never stored, so it cannot go stale.
// Only the "finished" latch is stored: derived completion resets monthly
// (assignments, Ready to assign) and would bring the bar back for good.

export const FIRSTRUN_DISMISSED_STORAGE = "worthnook_firstrun_dismissed";
export const FIRSTRUN_DONE_STORAGE = "worthnook_firstrun_done";

// Storage can be absent or throw; an unreadable flag means "not set".
function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
  }
}


export function FirstRunBar({ onOpenAddAccount }: { onOpenAddAccount: () => void }) {
  const location = useLocation();
  const connected = useSignedIn();
  const [dismissed, setDismissed] = useState(() => readFlag(FIRSTRUN_DISMISSED_STORAGE));
  const [finished, setFinished] = useState(() => readFlag(FIRSTRUN_DONE_STORAGE));

  const todayQ = useHouseholdToday(connected);
  const month = todayQ.month ?? "";
  const accountsQ = useAccounts(connected);
  const categoriesQ = useCategories(connected);
  const groupsQ = useCategoryGroups(connected);
  const planQ = useBudgetPlan(month, connected && Boolean(month));

  const createGroup = useCreateCategoryGroup();
  const createCategory = useCreateCategory();
  const [seeding, setSeeding] = useState(false);
  const [seedError, setSeedError] = useState<string | null>(null);

  const accounts = accountsQ.data;
  const categories = categoriesQ.data;
  const groups = groupsQ.data;
  const plan = planQ.data;

  // isLoading covers only the first load; stale empty arrays after an invalidation
  // would re-enable the starter plan and duplicate every group and category.
  const busy = [accountsQ, categoriesQ, groupsQ, planQ].some(
    (query) => query.isLoading || query.isFetching,
  );
  // A failed read is not an empty ledger: treating it as one misdirects the user
  // and duplicates groups the starter plan should reuse.
  const failed =
    accountsQ.isError || categoriesQ.isError || groupsQ.isError || planQ.isError;

  const readable = !!month && !todayQ.isError && !busy && !failed && !!accounts && !!categories && !!groups && !!plan;
  const planCategories = plan?.groups.flatMap((group) => group.categories) ?? [];
  // Card reservations do not count as funding.
  const step = !readable
    ? null
    : accounts.length === 0
      ? 1
      // A failed starter-plan run leaves real categories behind and the seeder is
      // resumable, so keep offering it. Count categories from the plan: reading it
      // stores card payment envelopes that look user-made.
      : seedError !== null || isPlanUnstarted(planCategories)
        ? 2
        : plan.readyToAssign > 0 &&
          !planCategories.some((category) => !category.isCreditCardPayment && category.assignedCents !== 0)
          ? 3
          : 0;

  useEffect(() => {
    if (step !== 0) return;
    writeFlag(FIRSTRUN_DONE_STORAGE);
    setFinished(true);
  }, [step]);

  const onSetupPage = ["/accounts", "/budget"].includes(location.pathname);
  if (!connected || dismissed || finished || step === null || step === 0 || !onSetupPage) return null;

  async function runStarterPlan() {
    setSeeding(true);
    setSeedError(null);
    try {
      await createStarterPlan({
        existingGroups: groups ?? [],
        existingCategories: categories ?? [],
        createGroup: async (vars) => (await createGroup.mutateAsync(vars)).group,
        createCategory: (vars) => createCategory.mutateAsync(vars),
      });
    } catch (err) {
      // The starter plan is resumable, so a retry completes it.
      setSeedError(err instanceof Error ? err.message : "Could not create the starter plan. Try again.");
    } finally {
      setSeeding(false);
    }
  }

  const copy = {
    1: {
      title: "Add an account",
      detail: "Figures stay at zero until an account exists.",
    },
    2: {
      title: "Set up categories",
      // No manual alternative: nothing can create a category by hand yet.
      detail: "Start from a standard set. Rename or delete them later.",
    },
    3: {
      title: "Fund your categories",
      detail: "Enter an amount in the Planned column.",
    },
  }[step];

  return (
    // Never an overlay: it must not cover the register.
    <section
      className="flex shrink-0 items-center gap-2 border-t bg-card px-4 py-2 sm:gap-4 sm:px-8 sm:py-3"
      aria-labelledby="firstrun-title"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-xs font-medium text-muted-foreground">Step {step} of 3</p>
        <h2 className="truncate font-heading text-sm font-medium" id="firstrun-title">{copy.title}</h2>
        <p className="hidden text-sm text-muted-foreground sm:block">{copy.detail}</p>
        {seedError ? (
          <p className="text-sm text-destructive" role="alert">{seedError}</p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        {step === 1 ? (
          <Button onClick={onOpenAddAccount}>Add account</Button>
        ) : null}

        {step === 2 ? (
          <Button
            onClick={() => void runStarterPlan()}
            disabled={seeding}
            aria-busy={seeding || undefined}
          >
            {seeding ? <Spinner data-icon="inline-start" /> : null}
            {seeding ? "Creating categories…" : "Use a starter plan"}
          </Button>
        ) : null}

        {step === 3 ? (
          <Link to="/budget" className={buttonVariants({ size: "sm" })}>Open Plan</Link>
        ) : null}

        <Button
          variant="ghost"
          size="sm"
          aria-label="Not now"
          onClick={() => {
            writeFlag(FIRSTRUN_DISMISSED_STORAGE);
            setDismissed(true);
          }}
        >
          <span className="hidden sm:inline">Not now</span>
          <span className="sm:hidden" aria-hidden="true">×</span>
        </Button>
      </div>
    </section>
  );
}
