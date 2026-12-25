/**
 * Whose data this browser is showing: a user id, or `guest` for the shelf of
 * logged-out visitors. Everything kept in the browser is filed under it, so
 * several people can sign in on one device without seeing each other's data.
 */
export type UserScope = string;

export const GUEST_SCOPE: UserScope = "guest";

/** The account from before there were several. Its data predates scopes. */
export const FIRST_USER_ID = "owner";

/** The scope's IndexedDB database. Only a user's own is ever replicated. */
export function databaseName(scope: UserScope): string {
  return scope === FIRST_USER_ID ? "tsundodb" : `tsundodb-${scope}`;
}

/** localStorage key for a preference that belongs to one scope. */
export function scopedKey(scope: UserScope, name: string): string {
  return `tsundo:${scope}:${name}`;
}
