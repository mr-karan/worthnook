import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useCategories } from "@/api/categories";
import { useRuleProposals, type RuleProposal } from "@/api/ai";
import { useCreateRule } from "@/api/rules";
import { invalidateLedger } from "@/api/invalidateLedger";
import { Panel } from "@/components/Panel";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

const DISMISSED_KEY = "worthnook_dismissed_rule_proposals";

function dismissedThisSession(): string[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(DISMISSED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((name): name is string => typeof name === "string") : [];
  } catch {
    return [];
  }
}

function RuleSummary({ proposal }: { proposal: RuleProposal }) {
  const categories = useCategories();
  const categoryName = (id: string) => categories.data?.find((category) => category.id === id)?.name ?? id;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>When {proposal.rule.triggerPayload.match === "all" ? "all" : "any"} of these match:</p>
      <ul className="list-inside list-disc pl-2">
        {proposal.rule.triggerPayload.conditions.map((condition, index) => (
          <li key={index}>{condition.field} {condition.op} {String(condition.value ?? "")}</li>
        ))}
      </ul>
      <p>Then:</p>
      <ul className="list-inside list-disc pl-2">
        {proposal.rule.actionPayload.actions.map((action, index) => (
          <li key={index}>{action.type === "set_category" ? `Set category to ${categoryName(action.value)}` :
            action.type === "set_payee" ? `Set payee to ${action.value}` :
              action.type === "set_account" ? `Set account to ${action.value}` : `Set notes to ${action.value.text}`}</li>
        ))}
      </ul>
    </div>
  );
}

export function SuggestedRules() {
  const proposals = useRuleProposals();
  const create = useCreateRule();
  const client = useQueryClient();
  const [dismissed, setDismissed] = useState(dismissedThisSession);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const remaining = proposals.data?.proposals.filter((proposal) =>
    !dismissed.includes(proposal.rule.name) && !accepted.includes(proposal.rule.name)) ?? [];

  function accept(proposal: RuleProposal) {
    setSaving(proposal.rule.name);
    create.mutate(proposal.rule, {
      onSuccess: () => {
        setAccepted((current) => [...current, proposal.rule.name]);
        invalidateLedger(client);
        toast.add({ title: `Rule ${proposal.rule.name} created`, type: "success" });
      },
      onError: (error) => toast.add({ title: error.message, type: "error" }),
      onSettled: () => setSaving(null),
    });
  }

  function dismiss(name: string) {
    const next = [...dismissed, name];
    setDismissed(next);
    try { sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(next)); } catch { /* best-effort browser session state */ }
  }

  return (
    <Panel title="Suggested rules" right={<Button type="button" size="sm" variant="outline"
      disabled={proposals.isPending || create.isPending}
      onClick={() => proposals.mutate()}>{proposals.isPending ? "Finding rules…" : "Find suggested rules"}</Button>}>
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-muted-foreground">Check each suggestion before you add a rule. Nothing changes until you accept.</p>
        {proposals.isError ? <p role="alert" className="text-destructive">{proposals.error.message}</p> : null}
        {proposals.data && remaining.length === 0 ? <p>No more suggested rules in this session.</p> : null}
        <ul className="flex flex-col divide-y">
          {remaining.map((proposal) => (
            <li key={proposal.rule.name} className="flex flex-col gap-2 py-3">
              <h3 className="font-medium">{proposal.title}</h3>
              <p>{proposal.reason}</p>
              <p className="text-muted-foreground">{proposal.evidence.matches} matching transactions; {Math.round(proposal.evidence.share * 100)}% use this category.</p>
              {proposal.evidence.examples.length > 0 ? <p className="text-muted-foreground">Examples: {proposal.evidence.examples.join(", ")}</p> : null}
              <RuleSummary proposal={proposal} />
              <div className="flex gap-2">
                <Button type="button" size="sm" disabled={create.isPending} onClick={() => accept(proposal)}>
                  {saving === proposal.rule.name ? "Adding…" : "Accept"}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={create.isPending}
                  onClick={() => dismiss(proposal.rule.name)}>Dismiss</Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}
