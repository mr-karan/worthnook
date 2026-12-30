import { ApiError } from "@/lib/api";

// The server's limits (server/src/auth/owner.ts).
// Inputs carry no maxLength: a cut paste saves a value the person never typed.
export const MAX_USERNAME_LENGTH = 32;
export const MAX_DISPLAY_NAME_LENGTH = 200;
export const MAX_PASSWORD_LENGTH = 256;

export const USERNAME_HINT = "2 to 32 characters: a to z, 0 to 9, dot, underscore or hyphen, starting with a letter or digit. Used to log in.";
export const DISPLAY_NAME_HINT = "Everyone in the household sees it beside your changes.";
export const PASSWORD_HINT = "8 to 256 characters.";

export type LoginField = "username" | "name" | "password" | "confirmation";
export type LoginFieldErrors = Partial<Record<LoginField, string>>;

/** The username the server stores for `value`: trimmed and lowercased. */
export function savedUsername(value: string): string {
  return value.trim().toLowerCase();
}

/** Shown live so a person never writes down a login the server does not hold. Not for a name it would refuse. */
export function savedUsernameNotice(value: string): string | undefined {
  const saved = savedUsername(value);
  return saved !== value && !usernameError(value) ? `You will log in as: ${saved}` : undefined;
}

export function usernameError(value: string): string | undefined {
  const username = savedUsername(value);
  if (!username) return "Enter a username.";
  if (username.length < 2) return "A username needs at least 2 characters.";
  if (username.length > MAX_USERNAME_LENGTH) return `A username has at most ${MAX_USERNAME_LENGTH} characters.`;
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(username)) return "A username uses only a to z, 0 to 9, dot, underscore and hyphen, and starts with a letter or digit.";
  return undefined;
}

export function displayNameError(value: string): string | undefined {
  const name = value.trim();
  if (!name) return "Enter a display name.";
  if (name.length > MAX_DISPLAY_NAME_LENGTH) return `Use at most ${MAX_DISPLAY_NAME_LENGTH} characters.`;
  if (/\p{Cc}/u.test(name)) return "Use one line of plain text.";
  return undefined;
}

export function passwordError(value: string): string | undefined {
  if (!value) return "Enter a password.";
  if (value.length < 8) return "Use at least 8 characters.";
  if (value.length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  return undefined;
}

export function confirmationError(password: string, confirmation: string): string | undefined {
  if (!confirmation) return "Type the password again.";
  return confirmation === password ? undefined : "Passwords do not match.";
}

export function serverFieldError(error: unknown): LoginFieldErrors | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.status === 409 && error.details?.code === "username_taken") return { username: error.message };
  const field = error.details?.field;
  if (error.status === 400 && (field === "username" || field === "name" || field === "password")) return { [field]: error.message };
  return undefined;
}

export function answerLost(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0;
}
