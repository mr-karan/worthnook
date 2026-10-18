import { z } from "zod";

import { isValidYmd } from "../time.ts";

const stringValue = z.string().min(1).max(2000);
const idValue = z.string().min(1).max(200);

const textCondition = (field: "payee" | "smsBody") =>
  z.discriminatedUnion("op", [
    z.strictObject({ field: z.literal(field), op: z.enum(["is", "isNot", "contains", "matches"]), value: stringValue }),
    z.strictObject({ field: z.literal(field), op: z.literal("oneOf"), value: z.array(stringValue).min(1) }),
  ]);

const idCondition = (field: "account" | "category") =>
  z.discriminatedUnion("op", [
    z.strictObject({ field: z.literal(field), op: z.literal("is"), value: idValue }),
    z.strictObject({ field: z.literal(field), op: z.literal("oneOf"), value: z.array(idValue).min(1) }),
  ]);

const ruleConditionSchema = z.union([
  textCondition("payee"),
  textCondition("smsBody"),
  z.discriminatedUnion("op", [
    z.strictObject({ field: z.literal("amount"), op: z.enum(["inflow", "outflow"]) }),
    z.strictObject({ field: z.literal("amount"), op: z.enum(["is", "gt", "lt", "isapprox"]), value: z.number().finite() }),
    z.strictObject({ field: z.literal("amount"), op: z.literal("between"), value: z.tuple([z.number().finite(), z.number().finite()]) }),
  ]),
  z.discriminatedUnion("op", [
    z.strictObject({ field: z.literal("date"), op: z.literal("is"), value: z.string().refine(isValidYmd, "must be a valid YYYY-MM-DD date") }),
    z.strictObject({ field: z.literal("date"), op: z.literal("month"), value: z.number().int().min(1).max(12) }),
    z.strictObject({ field: z.literal("date"), op: z.literal("year"), value: z.number().int().min(1970).max(9999) }),
  ]),
  idCondition("account"),
  idCondition("category"),
]);

export const ruleTriggerSchema = z.strictObject({
  match: z.enum(["all", "any"]).default("all"),
  // Empty + `all` is an intentional global rule. The action envelope and
  // strict schema still validate its effect.
  conditions: z.array(ruleConditionSchema),
});

const setNotesValue = z.strictObject({
  mode: z.enum(["replace", "append", "prepend"]),
  text: z.string().min(1).max(2000),
});

const ruleActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("set_account"), value: idValue }),
  z.strictObject({ type: z.literal("set_payee"), value: z.string().min(1).max(200) }),
  z.strictObject({ type: z.literal("set_category"), value: idValue }),
  z.strictObject({ type: z.literal("set_notes"), value: setNotesValue }),
]);

export const ruleActionsSchema = z.strictObject({
  actions: z.array(ruleActionSchema).min(1, "a rule needs at least one action"),
});
