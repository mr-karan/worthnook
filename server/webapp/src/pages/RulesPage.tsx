import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Download, ListFilter, MoreHorizontal, Plus, Trash2, Upload } from "lucide-react";

import type {
  NotesMode,
  Rule,
  RuleAction,
  RuleCondition,
  RuleInput,
  RuleStage,
  RulesExport,
  MatchMode,
} from "@/lib/rulesTypes";
import { useAccounts } from "@/api/accounts";
import { useCategories } from "@/api/categories";
import { useUsers } from "@/api/users";
import { DateField } from "@/components/DateField";
import { currencySymbol } from "@/lib/money";
import { conditionRow, parseCondition, type CondRow } from "./rules/conditionValues";
import { ruleSummary, type RuleNames } from "./rules/ruleSummary";
import { RuleEditorRow } from "./rules/RuleEditorRow";
import { SuggestedRules } from "./rules/SuggestedRules";
import {
  useRules,
  useCreateRule,
  useUpdateRule,
  useDeleteRule,
  useImportRules,
  exportRules,
} from "@/api/rules";
import { useSignedIn } from "@/hooks/useSession";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { PageHeader } from "@/components/PageHeader";
import { Panel } from "@/components/Panel";
import { EmptyState, ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// Base UI reads each Select trigger's text from `items`, so options are declared
// twice: once as data and once as rendered SelectItems.

const MATCH_MODE_ITEMS = [
  { label: "all", value: "all" },
  { label: "any", value: "any" },
];

const NOTES_MODE_ITEMS = [
  { label: "replace", value: "replace" },
  { label: "append", value: "append" },
  { label: "prepend", value: "prepend" },
];

const STAGE_ITEMS = [
  { label: "pre", value: "pre" },
  { label: "main", value: "main" },
  { label: "post", value: "post" },
];

const FIELD_OPTIONS = [
  { value: "payee", label: "Payee" },
  { value: "amount", label: "Amount" },
  { value: "date", label: "Date" },
  { value: "account", label: "Account" },
  { value: "category", label: "Category" },
  { value: "smsBody", label: "Bank message text" },
] as const;

const OPS_BY_FIELD: Record<string, { value: string; label: string }[]> = {
  payee: [
    { value: "is", label: "is" },
    { value: "isNot", label: "is not" },
    { value: "contains", label: "contains" },
    { value: "oneOf", label: "is one of" },
    { value: "matches", label: "matches a pattern (regular expression)" },
  ],
  amount: [
    { value: "is", label: "is" },
    { value: "isapprox", label: "is approx (±7.5%)" },
    { value: "gt", label: "greater than" },
    { value: "lt", label: "less than" },
    { value: "between", label: "between" },
    { value: "inflow", label: "is inflow" },
    { value: "outflow", label: "is outflow" },
  ],
  date: [
    { value: "is", label: "is" },
    { value: "month", label: "in month (1-12)" },
    { value: "year", label: "in year" },
  ],
  account: [
    { value: "is", label: "is" },
    { value: "oneOf", label: "is one of" },
  ],
  category: [
    { value: "is", label: "is" },
    { value: "oneOf", label: "is one of" },
  ],
  smsBody: [
    { value: "is", label: "is" },
    { value: "isNot", label: "is not" },
    { value: "contains", label: "contains" },
    { value: "oneOf", label: "is one of" },
    { value: "matches", label: "matches a pattern (regular expression)" },
  ],
};

const ACTION_OPTIONS = [
  { value: "set_payee", label: "Set payee" },
  { value: "set_account", label: "Set account" },
  { value: "set_category", label: "Set category" },
  { value: "set_notes", label: "Set notes" },
] as const;

const FIELD_ITEMS = FIELD_OPTIONS.map((o) => ({ label: o.label, value: o.value }));
const ACTION_ITEMS = ACTION_OPTIONS.map((o) => ({ label: o.label, value: o.value }));

const VALUELESS_OPS = new Set(["inflow", "outflow"]);

function valuePlaceholder(field: string, op: string): string {
  if (op === "oneOf") return "comma,separated,values";
  if (op === "matches") return "Pattern, for example ^amazon";
  if (field === "amount") return "For example -500";
  if (field === "date" && op === "month") return "1-12";
  if (field === "date" && op === "year") return "2026";
  return "value";
}

interface ActionRow {
  type: "set_payee" | "set_account" | "set_category" | "set_notes";
  value: string;
  mode: NotesMode;
}

function ruleToRows(rule: Rule | null): {
  name: string;
  stage: RuleStage;
  priority: string;
  match: MatchMode;
  conditions: CondRow[];
  actions: ActionRow[];
} {
  if (!rule) {
    return {
      name: "",
      stage: "main",
      priority: "100",
      match: "all",
      conditions: [{ field: "payee", op: "contains", value: "" }],
      actions: [{ type: "set_category", value: "", mode: "replace" }],
    };
  }
  return {
    name: rule.name,
    stage: rule.stage,
    priority: String(rule.priority),
    match: rule.triggerPayload.match,
    conditions: rule.triggerPayload.conditions.map(conditionRow),
    actions: rule.actionPayload.actions.map((a) =>
      a.type === "set_notes"
        ? { type: "set_notes", value: a.value.text, mode: a.value.mode }
        : { type: a.type, value: a.value, mode: "replace" },
    ),
  };
}

export function RulesPage() {
  const connected = useSignedIn();
  const usersQ = useUsers(connected);
  const accountsQ = useAccounts(connected);
  const categoriesQ = useCategories(connected);
  const rulesQ = useRules(connected);
  const deleteM = useDeleteRule();
  const importM = useImportRules();
  const openerRef = useRef<HTMLElement | null>(null);
  const newRuleRef = useRef<HTMLButtonElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [exporting, setExporting] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState("");

  function openCreate() {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : newRuleRef.current;
    setEditing(null);
    setDialogOpen(true);
  }
  function openEdit(rule: Rule, opener: HTMLButtonElement) {
    openerRef.current = opener;
    setEditing(rule);
    setDialogOpen(true);
  }

  // Learned rules are this install's habits, so export leaves them out.
  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const data = await exportRules();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "worthnook-rules.json";
      anchor.click();
      URL.revokeObjectURL(url);
      toast.add({ title: `Exported ${data.rules.length} manual ${data.rules.length === 1 ? "rule" : "rules"}`, type: "success" });
    } catch (err) {
      toast.add({ title: err instanceof Error ? err.message : "Could not export rules. Try again.", type: "error" });
    } finally {
      setExporting(false);
    }
  }

  // The server validates each rule, so a malformed file is rejected there.
  async function handleImportFile(file: File) {
    let payload: RulesExport;
    try {
      payload = JSON.parse(await file.text()) as RulesExport;
    } catch {
      toast.add({ title: "The file is not valid JSON.", type: "error" });
      return;
    }
    importM.mutate(payload, {
      onSuccess: (result) =>
        toast.add({ title: `Imported ${result.imported} ${result.imported === 1 ? "rule" : "rules"}`, type: "success" }),
      onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Could not import rules. Try again.", type: "error" }),
    });
  }

  const rules = rulesQ.data?.rules ?? [];
  const manualRuleCount = rules.filter((rule) => rule.triggerType !== "learned").length;

  const newButton = (
    <div className="flex items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="icon" />} aria-label="Import or export">
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={handleExport} disabled={exporting || !rulesQ.data}><Download />Export manual rules ({manualRuleCount})</DropdownMenuItem>
            <p className="px-2 py-1 text-xs text-muted-foreground">Learned rules are not included.</p>
            <DropdownMenuItem onClick={() => importInputRef.current?.click()} disabled={importM.isPending}><Upload />Import rules</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        hidden
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void handleImportFile(file);
        }}
      />
      <Button ref={newRuleRef} onClick={openCreate}>
        <Plus data-icon="inline-start" />
        New rule
      </Button>
    </div>
  );


  return (
    <>
      <PageHeader title="Rules" actions={newButton} />

      {usersQ.aiEnabled ? <SuggestedRules /> : null}
      <div className="grid gap-6">
      {rulesQ.isError ? (
        <ErrorState message={rulesQ.error?.message} onRetry={() => void rulesQ.refetch()} />
      ) : rulesQ.isLoading ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : rules.length === 0 ? (
        <EmptyState
          icon={ListFilter}
          title="No rules yet."
          hint="A rule files matching transactions for you. Use New rule to add one."
        />
      ) : (
        <Panel
          title="Rules"
          right={
            <span className="text-xs tabular-nums text-muted-foreground">
              {rules.length} {rules.length === 1 ? "rule" : "rules"}
            </span>
          }
        >
          <ul className="flex flex-col divide-y">
            {rules.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                names={{ accounts: accountsQ.data ?? [], categories: categoriesQ.data ?? [] }}
                onEdit={(event) => openEdit(rule, event.currentTarget)}
                onDelete={() => { setDeleteFailure(""); setDeleting(rule); }}
              />
            ))}
          </ul>
        </Panel>
      )}

      </div>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open && !deleteM.isPending) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleting ? `Delete ${deleting.name}?` : "Delete rule?"}</AlertDialogTitle>
            <AlertDialogDescription>Delete this rule? Existing transactions will stay the same.</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteFailure ? <FieldError role="alert">{deleteFailure}</FieldError> : null}
          <AlertDialogFooter className="flex-row justify-end border-t pt-4">
            <Button type="button" variant="ghost" disabled={deleteM.isPending} onClick={() => setDeleting(null)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={deleteM.isPending} onClick={() => {
              if (!deleting) return;
              setDeleteFailure("");
              deleteM.mutate(deleting.id, {
                onSuccess: () => { setDeleting(null); toast.add({ title: "Rule deleted", type: "success" }); },
                onError: (err) => setDeleteFailure(err instanceof Error ? err.message : "Could not delete the rule. Try again."),
              });
            }}>{deleteM.isPending ? "Deleting…" : "Delete rule"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <RuleDialog finalFocus={() => openerRef.current?.isConnected ? openerRef.current : newRuleRef.current} open={dialogOpen} onOpenChange={setDialogOpen} rule={editing} />
    </>
  );
}

function RuleRow({
  rule,
  names,
  onEdit,
  onDelete,
}: {
  rule: Rule;
  names: RuleNames;
  onEdit: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDelete: () => void;
}) {
  const update = useUpdateRule();

  if (!rule.valid) {
    return (
      <li className="flex items-center gap-3 py-3">
        <Badge variant="destructive">Invalid</Badge>
        {rule.triggerType === "learned" ? <Badge variant="outline">Learned</Badge> : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="truncate text-sm font-medium">{rule.name}</p>
          <p className="text-xs text-destructive">{rule.validationErrors.join(" · ")}</p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" onClick={onDelete} aria-label={`Delete ${rule.name}`}>
          <Trash2 />
        </Button>
      </li>
    );
  }

  return (
    <li className="flex items-center gap-3 py-3">
      <Switch
        checked={rule.enabled}
        aria-busy={update.isPending}
        aria-label={rule.enabled ? `Disable ${rule.name}` : `Enable ${rule.name}`}
        disabled={update.isPending}
        onCheckedChange={() =>
          update.mutate(
            { id: rule.id, input: { enabled: !rule.enabled } },
            {
              onSuccess: () => toast.add({ title: rule.enabled ? "Rule disabled" : "Rule enabled", type: "success" }),
              onError: (err) =>
                toast.add({ title: err instanceof Error ? err.message : "Could not change the rule. Try again.", type: "error" }),
            },
          )
        }
      />

      <Button
        type="button"
        variant="ghost"
        onClick={onEdit}
        aria-label={`Edit ${rule.name}`}
        className="h-auto min-w-0 flex-1 gap-3 px-2 py-1 text-left whitespace-normal"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{rule.name}</span>
            {rule.triggerType === "learned" ? <Badge variant="outline">Learned</Badge> : null}
            {!rule.enabled ? <Badge variant="secondary">Disabled</Badge> : null}
          </span>
          <span className="text-xs font-normal text-muted-foreground wrap-anywhere">
            {ruleSummary(rule, names)}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onDelete}
        aria-label={`Delete ${rule.name}`}
      >
        <Trash2 />
      </Button>
    </li>
  );
}

function RuleDialog({
  finalFocus,
  open,
  onOpenChange,
  rule,
}: {
  finalFocus: () => HTMLElement | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule: Rule | null;
}) {
  const [form, setForm] = useState(() => ruleToRows(rule));
  const [attempt, setAttempt] = useState(0);
  const showErrors = attempt > 0;
  const [failure, setFailure] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const create = useCreateRule();
  const update = useUpdateRule();
  const categoriesQ = useCategories(open);
  const accountsQ = useAccounts(open);
  const pending = create.isPending || update.isPending;

  useEffect(() => {
    if (open) {
      setForm(ruleToRows(rule));
      setAttempt(0);
      setFailure("");
      setAdvancedOpen(false);
      setAdvanced(rule?.triggerPayload.conditions.some((c) => c.op === "matches") ?? false);
    }
  }, [open, rule]);

  const nameInvalid = showErrors && !form.name.trim();
  const noActions = showErrors && form.actions.length === 0;
  const parsedConditions = form.conditions.map(parseCondition);
  const priorityInvalid = !/^-?\d+$/.test(form.priority.trim()) || !Number.isSafeInteger(Number(form.priority));

  useEffect(() => {
    if (showErrors) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempt]);

  function setCond(i: number, patch: Partial<CondRow>) {
    setForm((f) => ({
      ...f,
      conditions: f.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    }));
  }
  function setAction(i: number, patch: Partial<ActionRow>) {
    setForm((f) => ({
      ...f,
      actions: f.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)),
    }));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    const name = form.name.trim();
    setFailure("");
    if (!name || form.actions.length === 0 || form.actions.some((a) => !a.value.trim()) || parsedConditions.some((c) => c.error) || priorityInvalid) {
      if (priorityInvalid) setAdvancedOpen(true);
      setAttempt((value) => value + 1);
      return;
    }

    const conditions: RuleCondition[] = [];
    for (const parsed of parsedConditions) {
      if (parsed.condition) conditions.push(parsed.condition);
    }
    const actions: RuleAction[] = form.actions.map((a) =>
      a.type === "set_notes"
        ? { type: "set_notes", value: { mode: a.mode, text: a.value } }
        : { type: a.type, value: a.value.trim() },
    );

    const priority = Number(form.priority);
    const input: RuleInput = {
      name,
      stage: form.stage,
      priority,
      triggerPayload: { match: form.match, conditions },
      actionPayload: { actions },
    };

    const onDone = {
      onSuccess: () => {
        toast.add({ title: "Rule saved", type: "success" });
        onOpenChange(false);
      },
      onError: (err: unknown) =>
        setFailure(err instanceof Error ? err.message : "Could not save the rule. Try again."),
    };

    if (rule) update.mutate({ id: rule.id, input }, onDone);
    else create.mutate(input, onDone);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent finalFocus={finalFocus} className="flex max-h-9/10 flex-col gap-0 overflow-hidden p-0 md:max-w-3xl" aria-labelledby="rule-dialog-title">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-4 pr-12">
          <DialogTitle id="rule-dialog-title">{rule ? "Edit rule" : "New rule"}</DialogTitle>
          <DialogDescription>Choose which transactions match and how to update them.</DialogDescription>
        </DialogHeader>
        <form ref={formRef} onSubmit={submit} className="flex min-h-0 flex-col overflow-hidden">
          <FieldGroup className="min-h-0 gap-6 overflow-y-auto px-6 pb-6">
            <Field data-invalid={nameInvalid || undefined}>
              <FieldLabel htmlFor="rule-name">Name</FieldLabel>
              <Input
                id="rule-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Blinkit → Groceries"
                aria-invalid={nameInvalid || undefined}
                aria-describedby={nameInvalid ? "rule-name-error" : undefined}
                autoFocus
              />
              {nameInvalid ? (
                <FieldError id="rule-name-error" role="status">Give the rule a name.</FieldError>
              ) : null}
            </Field>

            <FieldSet className="gap-3">
              <FieldLegend variant="label">When a transaction matches</FieldLegend>
              {form.conditions.length > 1 ? <div className="flex flex-wrap items-center gap-2">
                <span>Match</span>
                <Select
                  items={MATCH_MODE_ITEMS}
                  value={form.match}
                  onValueChange={(v) => setForm((f) => ({ ...f, match: v === "any" ? "any" : "all" }))}
                >
                  <SelectTrigger aria-label="Match mode" className="w-20">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">all</SelectItem>
                      <SelectItem value="any">any</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <span>of these conditions</span>
              </div> : null}
              {form.conditions.map((c, i) => (
                <RuleEditorRow key={i} kind="condition" onRemove={() => setForm((f) => ({ ...f, conditions: f.conditions.filter((_, j) => j !== i) }))} field={
                  <Select
                    items={FIELD_ITEMS}
                    value={c.field}
                    onValueChange={(v) =>
                      setCond(i, { field: String(v), op: OPS_BY_FIELD[String(v)]?.[0]?.value ?? "is", value: "" })
                    }
                  >
                    <SelectTrigger aria-label={`Condition ${i + 1} field`} className="w-full min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {FIELD_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  } operator={<Select
                    items={(OPS_BY_FIELD[c.field] ?? []).filter((o) => advanced || o.value !== "matches").map((o) => ({ label: o.label, value: o.value }))}
                    value={c.op}
                    onValueChange={(v) => setCond(i, { op: String(v), value: "", upper: "" })}
                  >
                    <SelectTrigger aria-label={`Condition ${i + 1} operator`} className="w-full min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {(OPS_BY_FIELD[c.field] ?? []).filter((o) => advanced || o.value !== "matches").map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>}
                  >
                  {!VALUELESS_OPS.has(c.op) ? (
                    <Field className="min-w-0 gap-2" data-invalid={showErrors && !!parsedConditions[i]?.error || undefined}>
                      {c.field === "account" || c.field === "category" ? (
                        <ConditionPicker row={c} index={i} options={c.field === "account" ? accountsQ.data ?? [] : categoriesQ.data ?? []} error={showErrors ? parsedConditions[i]?.error : undefined} onChange={(value) => setCond(i, { value })} />
                      ) : c.field === "date" && c.op === "is" ? (
                        <DateField id={`condition-${i}`} aria-label={`Condition ${i + 1} value`} required value={c.value} onValueChange={(value) => setCond(i, { value })} />
                      ) : (
                        <>
                          <Input id={`condition-${i}`} aria-label={`Condition ${i + 1} ${c.op === "between" ? `minimum (${currencySymbol()})` : "value"}`} aria-invalid={showErrors && !!parsedConditions[i]?.error || undefined} aria-describedby={showErrors && parsedConditions[i]?.error ? `condition-${i}-error` : undefined} inputMode={c.field === "amount" ? "decimal" : undefined} value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} placeholder={c.op === "between" ? `Minimum (${currencySymbol()})` : c.field === "amount" ? `${valuePlaceholder(c.field, c.op)} (${currencySymbol()})` : valuePlaceholder(c.field, c.op)} />
                          {c.op === "between" ? <>
                            <Input id={`condition-${i}-upper`} aria-label={`Condition ${i + 1} maximum (${currencySymbol()})`} placeholder={`Maximum (${currencySymbol()})`} inputMode="decimal" value={c.upper ?? ""} onChange={(e) => setCond(i, { upper: e.target.value })} aria-invalid={showErrors && !!parsedConditions[i]?.error || undefined} aria-describedby={showErrors && parsedConditions[i]?.error ? `condition-${i}-error` : undefined} />
                          </> : null}
                        </>
                      )}
                      {c.field === "amount" ? <FieldDescription>Use negative amounts for money out.</FieldDescription> : null}
                      {showErrors && parsedConditions[i]?.error ? <FieldError id={`condition-${i}-error`}>{parsedConditions[i]?.error}</FieldError> : null}
                    </Field>
                  ) : null}
                </RuleEditorRow>
              ))}
              <Button
                type="button"
                variant="ghost"
                className="self-start px-0 has-data-[icon=inline-start]:pl-0"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    conditions: [...f.conditions, { field: "payee", op: "contains", value: "" }],
                  }))
                }
              >
                <Plus data-icon="inline-start" /> Add condition
              </Button>
            </FieldSet>

            <FieldSet className="gap-3" data-invalid={noActions || undefined}>
              <FieldLegend variant="label">Make these changes</FieldLegend>
              {form.actions.map((a, i) => (
                <RuleEditorRow key={i} kind="action" onRemove={() => setForm((f) => ({ ...f, actions: f.actions.filter((_, j) => j !== i) }))} field={
                  <Select
                    items={ACTION_ITEMS}
                    value={a.type}
                    onValueChange={(v) => { if (v === "set_payee" || v === "set_account" || v === "set_category" || v === "set_notes") setAction(i, { type: v, value: "" }); }}
                  >
                    <SelectTrigger aria-label={`Action ${i + 1} type`} className="w-full min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {ACTION_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  } operator={a.type === "set_notes" ? (
                    <Select
                      items={NOTES_MODE_ITEMS}
                      value={a.mode}
                      onValueChange={(v) => { if (v === "replace" || v === "append" || v === "prepend") setAction(i, { mode: v }); }}
                    >
                      <SelectTrigger aria-label={`Action ${i + 1} notes mode`} className="w-full min-w-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="replace">replace</SelectItem>
                          <SelectItem value="append">append</SelectItem>
                          <SelectItem value="prepend">prepend</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  ) : undefined}>
                  <Field className="gap-2" data-invalid={showErrors && !a.value.trim() || undefined}>
                  {a.type === "set_category" || a.type === "set_account" ? (
                    <Select
                      items={[
                        { label: a.type === "set_category" ? "Pick a category" : "Pick an account", value: null },
                        ...(a.type === "set_category"
                          ? (categoriesQ.data ?? []).map((c) => ({ label: c.name, value: c.id }))
                          : (accountsQ.data ?? []).map((ac) => ({ label: ac.name, value: ac.id }))),
                      ]}
                      value={a.value || null}
                      onValueChange={(v) => setAction(i, { value: v === null ? "" : String(v) })}
                    >
                      <SelectTrigger aria-invalid={showErrors && !a.value.trim() || undefined} aria-describedby={showErrors && !a.value.trim() ? `action-${i}-error` : undefined} aria-label={`Action ${i + 1} value`} className="w-full min-w-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {(a.type === "set_category"
                            ? (categoriesQ.data ?? []).map((c) => ({ id: c.id, name: c.name }))
                            : (accountsQ.data ?? []).map((ac) => ({ id: ac.id, name: ac.name }))
                          ).map((o) => (
                            <SelectItem key={o.id} value={o.id}>
                              {o.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      aria-invalid={showErrors && !a.value.trim() || undefined} aria-describedby={showErrors && !a.value.trim() ? `action-${i}-error` : undefined} aria-label={`Action ${i + 1} value`}
                      value={a.value}
                      onChange={(e) => setAction(i, { value: e.target.value })}
                      placeholder={a.type === "set_payee" ? "payee name" : "notes text"}
                      className="w-full min-w-0"
                    />
                  )}
                  {showErrors && !a.value.trim() ? <FieldError id={`action-${i}-error`} className="w-full">Enter or choose an action value.</FieldError> : null}
                  </Field>
                </RuleEditorRow>
              ))}
              {noActions ? (
                <FieldError id="rule-actions-error" role="status">Add at least one action.</FieldError>
              ) : null}
              <Button
                type="button"
                aria-invalid={noActions || undefined}
                aria-describedby={noActions ? "rule-actions-error" : undefined}
                variant="ghost"
                className="self-start px-0 has-data-[icon=inline-start]:pl-0"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    actions: [...f.actions, { type: "set_category", value: "", mode: "replace" }],
                  }))
                }
              >
                <Plus data-icon="inline-start" /> Add action
              </Button>
            </FieldSet>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="text-sm">
              <CollapsibleTrigger render={<Button type="button" variant="ghost" className="group px-0 has-data-[icon=inline-start]:pl-0" />}>
                <ChevronDown data-icon="inline-start" aria-hidden="true" className="transition-transform group-aria-expanded:rotate-180" />
                Advanced
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-3 grid gap-4 sm:grid-cols-2">
                <Field className="sm:col-span-2" orientation="horizontal">
                  <Switch id="advanced-matching" checked={advanced} onCheckedChange={setAdvanced} disabled={form.conditions.some((c) => c.op === "matches")} />
                  <FieldLabel htmlFor="advanced-matching">Show regular expressions</FieldLabel>
                </Field>
                <Field>
                  <FieldLabel htmlFor="rule-stage">Run stage</FieldLabel>
                  <Select
                    items={STAGE_ITEMS}
                    value={form.stage}
                    onValueChange={(v) => { if (v === "pre" || v === "main" || v === "post") setForm((f) => ({ ...f, stage: v })); }}
                  >
                    <SelectTrigger id="rule-stage" aria-label="Run stage" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="pre">pre</SelectItem>
                        <SelectItem value="main">main</SelectItem>
                        <SelectItem value="post">post</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="rule-priority">Order (lower runs first)</FieldLabel>
                  <Input
                    aria-invalid={showErrors && priorityInvalid || undefined}
                    aria-describedby={showErrors && priorityInvalid ? "rule-priority-error" : undefined}
                    id="rule-priority"
                    type="number"
                    value={form.priority}
                    onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}
                    className="tabular-nums"
                  />
                </Field>
              </CollapsibleContent>
            </Collapsible>

            {showErrors && priorityInvalid ? <FieldError id="rule-priority-error">Enter a whole-number order in Advanced.</FieldError> : null}
            {accountsQ.isError || categoriesQ.isError ? <FieldError>Could not load accounts or categories. Close and try again.</FieldError> : null}
            {failure ? <FieldError role="alert">{failure}</FieldError> : null}
          </FieldGroup>
            <DialogFooter className="shrink-0 flex-row justify-end border-t px-6 py-3">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save rule"}
              </Button>
            </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConditionPicker({ row, index, options, error, onChange }: {
  row: CondRow;
  index: number;
  options: readonly { id: string; name: string }[];
  error?: string;
  onChange: (value: string) => void;
}) {
  const items = options.map((item) => ({ label: item.name, value: item.id }));
  const trigger = <SelectTrigger id={`condition-${index}`} className="w-full" aria-label={`Condition ${index + 1} value`} aria-invalid={!!error || undefined} aria-describedby={error ? `condition-${index}-error` : undefined}><SelectValue placeholder={row.op === "oneOf" ? "Choose one or more" : "Choose one"} /></SelectTrigger>;
  const content = <SelectContent><SelectGroup>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent>;
  return row.op === "oneOf" ? (
    <Select multiple items={items} value={row.value ? row.value.split(",") : []} onValueChange={(values) => onChange(values.join(","))}>{trigger}{content}</Select>
  ) : (
    <Select items={items} value={row.value || null} onValueChange={(value) => onChange(value ?? "")}>{trigger}{content}</Select>
  );
}
