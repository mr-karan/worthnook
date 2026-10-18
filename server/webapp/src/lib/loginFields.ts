import { ApiError } from "@/lib/api";


export const USERNAME_HINT = "3 to 32 characters: a to z, 0 to 9, dot, underscore or hyphen. Used to log in.";
export const DISPLAY_NAME_HINT = "Write it as bank messages show it. Worthnook treats a bank message that names this person as a transfer between your own accounts.";
export const PASSWORD_HINT = "8 to 128 characters.";
export const MAX_DISPLAY_NAME_LENGTH = 64;

export type LoginField = "username" | "name" | "password" | "confirmation";
export type LoginFieldErrors = Partial<Record<LoginField, string>>;

export function usernameError(value: string): string | undefined {
  const username = value.trim().toLowerCase();
  if (!username) return "Enter a username.";
  if (username.length < 3) return "A username needs at least 3 characters.";
  if (username.length > 32) return "A username has at most 32 characters.";
  if (!/^[a-z0-9._-]+$/.test(username)) return "A username uses only a to z, 0 to 9, dot, underscore and hyphen.";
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
  if (value.length > 128) return "Use at most 128 characters.";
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
