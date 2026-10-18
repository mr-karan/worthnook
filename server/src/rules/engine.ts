// Orchestrates rules by stage (pre, main, post) then priority. Rules are server-owned
// configuration, not financial resources.

import { eq } from "drizzle-orm";

import { rules } from "../db/schema.ts";
import { log } from "../log.ts";
import type { DbOrTx } from "../repos/command.ts";
import { applyActions, type ActionPayload } from "./actions.ts";
import { ruleActionsSchema, ruleTriggerSchema } from "./schema.ts";
import {
  compileConditions,
  type Stage,
  type TxnLike,
} from "./conditions.ts";

const RULE_WRITABLE_FIELDS = [
  "accountId",
  "payeeName",
  "categoryId",
  "notes",
] as const;

export type { TxnLike } from "./conditions.ts";

const STAGE_RANK: Record<Stage, number> = { pre: 0, main: 1, post: 2 };

function stageRank(stage: string | undefined): number {
  return stage && stage in STAGE_RANK ? STAGE_RANK[stage as Stage] : STAGE_RANK.main;
}

interface CompiledRule {
  id: string;
  name: string;
  triggerType: string;
  matches: (txn: TxnLike) => boolean;
  action: ActionPayload;
  rank: number;
  priority: number;
  createdAt: number;
}

function compile(row: {
  id: string;
  name: string;
  triggerType: string;
  triggerPayload: string;
  actionPayload: string;
  stage: string;
  priority: number;
  createdAt: number;
}): CompiledRule | null {
  // A malformed rule must never crash ingest or match-all: strict validation makes it inert.
  try {
    const trigger = ruleTriggerSchema.safeParse(JSON.parse(row.triggerPayload));
    const action = ruleActionsSchema.safeParse(JSON.parse(row.actionPayload));
    if (!trigger.success || !action.success) {
      log.warn("rules_invalid_skipped", { ruleId: row.id });
      return null;
    }
    return {
      id: row.id,
      name: row.name,
      triggerType: row.triggerType,
      matches: compileConditions(trigger.data),
      action: action.data as ActionPayload,
      rank: stageRank(row.stage),
      priority: row.priority,
      createdAt: row.createdAt,
    };
  } catch {
    return null;
  }
}

/** One rule's effect: the rule that fired and the fields it moved. Recorded only when a field changed. */
export interface RuleApplication {
  ruleId: string;
  ruleName: string;
  triggerType: string;
  changes: { field: string; before: unknown; after: unknown }[];
}

export type RuleTrace = RuleApplication[];

export function compileEnabled(db: DbOrTx): CompiledRule[] {
  const rows = db.select().from(rules).where(eq(rules.enabled, true)).all();
  return rows
    .map((r) =>
      compile({
        id: r.id,
        name: r.name,
        triggerType: r.triggerType,
        triggerPayload: r.triggerPayload,
        actionPayload: r.actionPayload,
        stage: r.stage,
        priority: r.priority,
        createdAt: r.createdAt,
      }),
    )
    .filter((r): r is CompiledRule => r !== null)
    .sort(
      (a, b) =>
        a.rank - b.rank || a.priority - b.priority ||
        Number(b.triggerType === "learned") - Number(a.triggerType === "learned") ||
        a.createdAt - b.createdAt,
    );
}

/**
 * Runs enabled rules by stage, then priority ascending, then createdAt, returning the txn and a
 * trace. A RuleApplication is recorded only for a rule that changed a RULE_WRITABLE_FIELD;
 * `before`/`after` bracket that rule alone, so later overwrites get their own entry (provenance.ts
 * resolves the final value).
 */
export function runRulesTraced(
  db: DbOrTx,
  txn: TxnLike,
  compiled = compileEnabled(db),
): { txn: TxnLike; trace: RuleTrace } {
  const trace: RuleTrace = [];
  let out = txn;
  for (const rule of compiled) {
    if (!rule.matches(out)) continue;
    const before = out;
    const after = applyActions(rule.action, out);
    const changes: RuleApplication["changes"] = [];
    const beforeRec = before as Record<string, unknown>;
    const afterRec = after as Record<string, unknown>;
    for (const field of RULE_WRITABLE_FIELDS) {
      if (beforeRec[field] !== afterRec[field]) {
        changes.push({
          field,
          before: beforeRec[field] ?? null,
          after: afterRec[field] ?? null,
        });
      }
    }
    if (changes.length > 0) {
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        triggerType: rule.triggerType,
        changes,
      });
    }
    out = after;
  }
  return { txn: out, trace };
}

/** Runs the enabled rules and discards the trace. */
export function runRules(db: DbOrTx, txn: TxnLike): TxnLike {
  return runRulesTraced(db, txn).txn;
}

/**
 * Runs the engine for a transaction write. A field the caller explicitly named in THIS request
 * wins over any rule: after the full engine runs (so chaining still works), each explicit field
 * is stamped back to its pre-rule value. Add no further precedence here.
 *
 * Callers MUST run this inside the recordCommand transaction so a rule's effect commits
 * atomically with the write.
 */
export function runRulesForWrite(
  db: DbOrTx,
  txn: TxnLike,
  explicit: ReadonlySet<string>,
): TxnLike {
  return runRulesForWriteTraced(db, txn, explicit).txn;
}

/**
 * Traced twin of runRulesForWrite. Applies the same explicit-field stamping and drops trace
 * entries for those fields, so provenance never claims a rule set a caller-chosen value. An
 * application left with no changes is removed.
 */
export function runRulesForWriteTraced(
  db: DbOrTx,
  txn: TxnLike,
  explicit: ReadonlySet<string>,
  compiled = compileEnabled(db),
): { txn: TxnLike; trace: RuleTrace } {
  const { txn: ruled, trace } = runRulesTraced(db, txn, compiled);
  if (explicit.size === 0) return { txn: ruled, trace };
  const out: TxnLike = { ...ruled };
  const src = txn as Record<string, unknown>;
  const dst = out as Record<string, unknown>;
  for (const field of RULE_WRITABLE_FIELDS) {
    if (explicit.has(field)) dst[field] = src[field] ?? null;
  }
  const filtered: RuleTrace = [];
  for (const application of trace) {
    const changes = application.changes.filter(
      (change) => !explicit.has(change.field),
    );
    if (changes.length > 0) filtered.push({ ...application, changes });
  }
  return { txn: out, trace: filtered };
}
