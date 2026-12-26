import { z } from "zod";

import { isPublicApi } from "./auth/sessions.ts";
import { isQuery, type Operation } from "./routes/operation.ts";

const json = (schema: unknown) => ({ "application/json": { schema } });

function describe({ name, description, schema, method, path, param, optionalBody, output }: Operation) {
  const parameters: object[] = [];
  if (param) parameters.push({ name: param, in: "path", required: true, schema: { type: "string" } });
  const input = schema && z.toJSONSchema(schema, { io: "input" });
  if (input && isQuery(method)) {
    for (const [key, field] of Object.entries(input.properties ?? {})) {
      parameters.push({ name: key, in: "query", required: input.required?.includes(key) ?? false, schema: field });
    }
  }
  const created = name.startsWith("create_") || name === "setup_owner" || name === "accept_invite";
  const response = output ? z.toJSONSchema(output) : name === "monthly_history"
    ? { type: "array", items: { type: "object" } } : { type: "object" };
  const success = name === "ask" || name === "events"
    ? { description: "Server-sent events", content: { "text/event-stream": { schema: { type: "string" } } } }
    : { description: "Success", content: json(response) };
  return {
    operationId: name, summary: description, parameters,
    ...(isPublicApi(method, path) ? { security: [] } : {}),
    ...(input && !isQuery(method) ? { requestBody: { required: !optionalBody, content: json(input) } } : {}),
    responses: {
      [created ? "201" : "200"]: success,
      ...(name === "mark_bill_paid" ? { "201": { ...success, description: "New payment booked" } } : {}),
      default: { description: "Request failed", content: json({ $ref: "#/components/schemas/Error" }) },
    },
  };
}

export function openApi(operations: Operation[], version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of operations) {
    const key = op.path.replace(/:(\w+)/g, "{$1}");
    (paths[key] ??= {})[op.method.toLowerCase()] = describe(op);
  }
  return {
    openapi: "3.1.0",
    info: { title: "Worthnook", version, description: "Dates use YYYY-MM-DD. Money uses integer minor units. Spending is negative." },
    security: [{ bearer: [] }, { session: [] }],
    paths,
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer" },
        session: { type: "apiKey", in: "cookie", name: "worthnook_session" },
      },
      schemas: { Error: { type: "object", required: ["code", "error"], properties: { code: { type: "string" }, error: { type: "string" } } } },
    },
  };
}
