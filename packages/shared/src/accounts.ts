/**
 * Rules for new usernames and passwords. Accounts that predate them keep what
 * they have, so signing in never applies them.
 */
export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{2,32}$/;
export const USERNAME_RULE =
  "Usernames are 2 to 32 letters, digits, hyphens or underscores.";

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 1024;
export const PASSWORD_RULE = `Passwords need at least ${PASSWORD_MIN_LENGTH} characters.`;

/** What is wrong with a new account's credentials, or null when they are fine. */
export function credentialsProblem(
  username: string,
  password: string,
): string | null {
  if (!USERNAME_PATTERN.test(username)) return USERNAME_RULE;
  return passwordProblem(password);
}

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return PASSWORD_RULE;
  if (password.length > PASSWORD_MAX_LENGTH)
    return `Passwords can have at most ${PASSWORD_MAX_LENGTH} characters.`;
  return null;
}
