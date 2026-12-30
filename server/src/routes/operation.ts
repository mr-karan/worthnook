import type { Context, Handler, Hono } from "hono";
import { matchedRoutes } from "hono/route";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { actorName } from "../auth/sessions.ts";
import { ledgerOperation } from "../repos/command.ts";
import { readJson } from "./_fields.ts";

interface Options {
  optionalBody?: boolean;
  multipart?: boolean;
  agentBody?: z.ZodType;
  /** Shortens a successful reply for MCP. HTTP keeps the full one, which the web app draws from. */
  agentReply?: (data: unknown, args: Record<string, unknown>) => unknown;
  output?: z.ZodObject;
  /** The reply for OpenAPI only, so clients made from it are typed. `output` goes to MCP too. */
  reply?: z.ZodObject;
}

interface Definition extends Options {
  handle: (c: Context<AppEnv, any>, input: any) => Response | Promise<Response>;
  name: string;
  description: string;
  schema: z.ZodType | null;
}

const definitions = new WeakMap<object, Definition>();
const empty = z.strictObject({});

export function isQuery(method: string) {
  return method === "GET" || method === "HEAD" || method === "DELETE";
}

/** An MCP tool's arguments: the path ID and query fields, or the request under `body`. */
export function toolInput({ method, param, schema, agentBody }: Pick<Operation, "method" | "param" | "schema" | "agentBody">) {
  const fields: Record<string, z.ZodType> = {};
  if (param) fields[param] = z.string().regex(/^[a-zA-Z0-9_-]+$/);
  if (schema instanceof z.ZodObject && isQuery(method)) Object.assign(fields, schema.shape);
  else if (schema) fields.body = agentBody ?? schema;
  return z.strictObject(fields);
}

/** File uploads carry the choices as one JSON field. Reject repeated parts instead of picking one. */
async function readUpload(c: Context<AppEnv>) {
  try {
    const parts = await c.req.formData();
    const body = Object.fromEntries(parts.entries());
    if (Object.keys(body).length !== [...parts.keys()].length) throw new Error();
    return { ...body, choices: JSON.parse(String(body.choices)) as unknown };
  } catch {
    throw new DomainError("Send a file and choices as multipart form data.", 400, "invalid_upload");
  }
}

/** Register the validator with its handler. HTTP, OpenAPI and MCP use this same definition. */
export function operation<P extends string, S extends z.ZodType | null>(
  router: Hono<AppEnv>, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: P,
  name: string, description: string, schema: S,
  handle: (c: Context<AppEnv, P>, input: z.output<S>) => Response | Promise<Response>,
  options: Options = {},
): void {
  const handler: Handler<AppEnv, P> = async c => {
    const query = isQuery(c.req.method);
    if (!query || !schema) empty.parse(c.req.query());
    const raw = !schema ? undefined : query
      ? Object.fromEntries(Object.entries(c.req.queries()).map(([k, v]) => [k, v.length === 1 ? v[0] : v]))
      : options.multipart ? await readUpload(c) : await readJson(c, options.optionalBody);
    const input = schema?.parse(raw) as z.output<S>;
    if (method === "GET") return handle(c, input);
    const app = c.get("app");
    return ledgerOperation.run({ name, actor: () => actorName(c), person: c.get("session")?.user, ...(app && { change: { accessId: app.id } }) }, () => handle(c, input));
  };
  definitions.set(handler, { name, description, schema, handle, ...options });
  router.on(method, path, handler);
}

export function operations(app: Hono<AppEnv>) {
  return app.routes.flatMap(({ method, path, handler }) => {
    const op = definitions.get(handler);
    return op ? [{ ...op, path, method, param: path.match(/:(\w+)/)?.[1] }] : [];
  });
}

/** The names of the operations the router found for this request, for middleware that runs before them. The first one answers. */
export const matchedOperations = (c: Context<AppEnv>) =>
  matchedRoutes(c).flatMap(({ handler }) => definitions.get(handler)?.name ?? []);

export type Operation = ReturnType<typeof operations>[number];
