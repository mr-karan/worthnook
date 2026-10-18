import { APIError } from "better-auth/api";
import { Hono, type Context } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { MAX_PASSWORD_LENGTH, passwordProblem } from "../auth/passwords.ts";
import type { WebAuth } from "../auth/sessions.ts";
import { normalizeUsername, usernameProblem } from "../auth/usernames.ts";
import {
  createLogin,
  findIdentityRole,
  findUser,
  findUserByUsername,
  listUserLogins,
  renameUser,
  setUserPassword,
  type UserLogin,
} from "../auth/users.ts";
import { authUsers } from "../db/schema.ts";
import { DomainError, jsonError } from "../errors.ts";
import { readJson, registerContracts, createdJson } from "./_fields.ts";
import { displayNameField } from "./users.ts";

export const adminUsersRouter = new Hono<AppEnv>();

const roleField = z.enum(authUsers.role.enumValues);
const usernameInput = z.string().min(1).max(128);
const passwordInput = z.string().min(1).max(MAX_PASSWORD_LENGTH);

const createSchema = z.strictObject({
  username: usernameInput,
  name: displayNameField,
  password: passwordInput,
  role: roleField.default("member"),
});
const renameSchema = z.strictObject({ username: usernameInput.optional(), name: displayNameField.optional() })
  .refine((change) => change.username !== undefined || change.name !== undefined, "send username, name or both");
const passwordSchema = z.strictObject({ password: passwordInput });

const userLoginResponse = z.strictObject({
  id: z.string(),
  name: z.string(),
  username: z.string(),
  role: roleField,
  canLogIn: z.boolean(),
});
const listResponse = z.strictObject({ users: z.array(userLoginResponse) });
const userResponse = z.strictObject({ user: userLoginResponse });
const okResponse = z.strictObject({ ok: z.literal(true) });

adminUsersRouter.use("*", async (c, next) => {
  const userId = c.get("userId");
  if (userId === null || findIdentityRole(c.get("db"), userId) !== "admin") {
    return jsonError(c, 403, "admin_required", "Only an admin can manage household logins.");
  }
  await next();
});

function requireWeb(c: Context<AppEnv>): WebAuth {
  const web = c.get("web");
  if (!web) throw new DomainError("Browser login is not configured on this server.", 503, "login_unavailable");
  return web;
}

function userLogin(c: Context<AppEnv>, id: string): UserLogin {
  const user = listUserLogins(c.get("db")).find((login) => login.id === id);
  if (!user) throw new DomainError("No user has this id.", 404, "user_not_found");
  return user;
}

function invalid(field: string, problem: string): never {
  throw new DomainError(problem, 400, "invalid_login", { field });
}

function usernameTaken(username: string): never {
  throw new DomainError(`Another user already has the username "${normalizeUsername(username)}".`, 409, "username_taken");
}

function isUsernameUniqueConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ("code" in error && error.code === "SQLITE_CONSTRAINT_UNIQUE" && error.message === "UNIQUE constraint failed: auth_users.username") return true;
  return isUsernameUniqueConflict(error.cause);
}

adminUsersRouter.get("/", (c) => c.json({ users: listUserLogins(c.get("db")) } satisfies z.input<typeof listResponse>));

adminUsersRouter.post("/", async (c) => {
  const { role, ...draft } = createSchema.parse(await readJson(c));
  const result = await createLogin(c.get("db"), draft, { role, precondition: "any_install" });
  switch (result.kind) {
    case "created":
      return createdJson(c, `/api/v1/admin/users/${result.user.id}`, { user: userLogin(c, result.user.id) } satisfies z.input<typeof userResponse>);
    case "invalid":
      return invalid(result.field, result.problem);
    case "username_taken":
      return usernameTaken(result.username);
    case "install_claimed":
      throw new Error("an any_install login was refused as install_claimed");
  }
});

adminUsersRouter.patch("/:id", async (c) => {
  const change = renameSchema.parse(await readJson(c));
  const web = requireWeb(c);
  const id = c.req.param("id");
  const user = findUser(c.get("db"), id);
  if (!user) throw new DomainError("No user has this id.", 404, "user_not_found");
  const { username, name } = change;
  if (username !== undefined) {
    const problem = usernameProblem(username);
    if (problem !== undefined) invalid("username", problem);
    const holder = findUserByUsername(c.get("db"), username);
    if (holder !== undefined && holder.id !== id) usernameTaken(username);
  }
  // The library counts a user's own username as taken, so an unchanged one is left out.
  const newUsername = username === undefined || normalizeUsername(username) === user.username ? undefined : username;
  try {
    await renameUser(web, id, { ...(newUsername === undefined ? {} : { username: newUsername }), ...(name === undefined ? {} : { name }) });
  } catch (error) {
    if (newUsername !== undefined && (
      (error instanceof APIError && error.body?.code === "USERNAME_IS_ALREADY_TAKEN") || isUsernameUniqueConflict(error)
    )) {
      usernameTaken(newUsername);
    }
    throw error;
  }
  return c.json({ user: userLogin(c, id) } satisfies z.input<typeof userResponse>);
});

adminUsersRouter.post("/:id/password", async (c) => {
  const { password } = passwordSchema.parse(await readJson(c));
  const web = requireWeb(c);
  const id = c.req.param("id");
  if (!findUser(c.get("db"), id)) throw new DomainError("No user has this id.", 404, "user_not_found");
  const problem = passwordProblem(password);
  if (problem !== undefined) invalid("password", problem);
  await setUserPassword(web, c.get("db"), id, password);
  return c.json({ ok: true } satisfies z.input<typeof okResponse>);
});

const adminRequired = { description: "The session user is not an admin.", codes: ["admin_required"] };
const originRefused = { description: "The Origin is not the web app's.", codes: ["origin_refused"] };
const invalidLogin = {
  description: "A field is malformed or refused.",
  codes: ["validation_failed", "invalid_json", "invalid_login"],
  fields: { field: z.enum(["username", "name", "password"]).optional() },
};
const notFound = { description: "No user has this id.", codes: ["user_not_found"] };

registerContracts("/api/v1/admin/users", {
  "GET /": {
    summary: "List household logins",
    description: "Admin session only. Lists every user with role and whether the user can log in.",
    responses: { 200: listResponse },
    errors: { 403: adminRequired },
  },
  "POST /": {
    summary: "Add a household login",
    description: "Admin session only. Creates a user with a username and password. role defaults to member; both roles have the same ledger rights, and an admin also manages logins.",
    body: createSchema,
    responses: { 201: userResponse },
    errors: {
      400: invalidLogin,
      403: { description: "Not an admin, or a refused Origin.", codes: [...adminRequired.codes, ...originRefused.codes] },
      409: { description: "Another user has the username.", codes: ["username_taken"] },
    },
  },
  "PATCH /:id": {
    summary: "Rename a household login",
    description: "Admin session only. Changes the username, the display name or both. The id, sessions and API keys stay.",
    body: renameSchema,
    responses: { 200: userResponse },
    errors: {
      400: invalidLogin,
      403: { description: "Not an admin, or a refused Origin.", codes: [...adminRequired.codes, ...originRefused.codes] },
      404: notFound,
      409: { description: "Another user has the username.", codes: ["username_taken"] },
    },
  },
  "POST /:id/password": {
    summary: "Reset a household login's password",
    description: "Admin session only. Sets a new password and ends every browser session of that user. API keys keep working.",
    body: passwordSchema,
    responses: { 200: okResponse },
    errors: {
      400: invalidLogin,
      403: { description: "Not an admin, or a refused Origin.", codes: [...adminRequired.codes, ...originRefused.codes] },
      404: notFound,
    },
  },
});
