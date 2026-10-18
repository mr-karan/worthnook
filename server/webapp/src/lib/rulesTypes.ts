// TS mirror of the server rules JSON shapes (server/src/rules/*, routes/rules.ts).
// Rules are server-only config; the web app is their only editor.

export type RuleStage = "pre" | "main" | "post";
export type MatchMode = "all" | "any";
export type TriggerType = "user" | "learned";
export type NotesMode = "replace" | "append" | "prepend";

export interface RuleCondition {
  field: string;
  op: string;
  value?: unknown;
}

export interface RuleTriggerPayload {
  match: MatchMode;
  conditions: RuleCondition[];
}

export type RuleAction =
  | { type: "set_payee"; value: string }
  | { type: "set_account"; value: string }
  | { type: "set_category"; value: string }
  | { type: "set_notes"; value: { mode: NotesMode; text: string } };

export interface RuleActionPayload {
  actions: RuleAction[];
}

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  triggerType: TriggerType;
  stage: RuleStage;
  triggerPayload: RuleTriggerPayload;
  actionPayload: RuleActionPayload;
  createdAt: number;
  updatedAt: number;
  valid: boolean;
  validationErrors: string[];
}

export interface RuleInput {
  name: string;
  enabled?: boolean;
  stage?: RuleStage;
  priority?: number;
  triggerType?: TriggerType;
  triggerPayload: RuleTriggerPayload;
  actionPayload: RuleActionPayload;
}

export interface RulesResponse {
  rules: Rule[];
}

// What PATCH /transactions/:id answers. With relearn the server repointed the
// payee's learned rule whenever the row has a payee; a hand-written user rule
// is never rewritten.
export interface RecategoriseResult {
  transaction: { payeeName: string | null };
  revision: string;
}

// An export file (GET /rules/export). Each entry is a serialized rule; learned
// rules are excluded by default. The same array round-trips back to POST
// /rules/import, which ignores the read-only fields.
export interface RulesExport {
  version: number;
  rules: Rule[];
}

export interface ImportRulesResult {
  imported: number;
  rules: Rule[];
}
