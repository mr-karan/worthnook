// The username plugin's configuration (src/auth/sessions.ts) applies these rules and checks uniqueness.

export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 32;
const USERNAME_CHARACTERS = /^[a-z0-9._-]+$/;

/** Usernames are stored lowercase and matched case-insensitively. */
export function normalizeUsername(username: string): string {
  return username.toLowerCase();
}

export function hasUsernameCharacters(username: string): boolean {
  return USERNAME_CHARACTERS.test(normalizeUsername(username));
}

/** Judges the normalized form. */
export function usernameProblem(username: string): string | undefined {
  const normalized = normalizeUsername(username);
  if (normalized.length < MIN_USERNAME_LENGTH) return `A username needs at least ${MIN_USERNAME_LENGTH} characters.`;
  if (normalized.length > MAX_USERNAME_LENGTH) return `A username has at most ${MAX_USERNAME_LENGTH} characters.`;
  if (!hasUsernameCharacters(normalized)) return "A username uses only a to z, 0 to 9, dot, underscore and hyphen.";
  return undefined;
}
