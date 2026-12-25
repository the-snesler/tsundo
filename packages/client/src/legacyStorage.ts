import { SESSION_KEY } from "./session";
import { FIRST_USER_ID, scopedKey } from "./userScope";

/**
 * Brings localStorage written by older versions up to date, once, before
 * anything reads it, so a returning browser keeps its sign-in, cached settings,
 * list views and the manual Planned order. Imported first by entry.client.tsx
 * for that reason.
 */
const LEGACY_PREFIX = /^shelfie(?=[.:])/;

/** The app was called Shelfie before it was Tsundo, and its keys were prefixed
 *  `shelfie.` / `shelfie:`. */
export function migrateLegacyStorage(storage: Storage): void {
  for (const key of keys(storage).filter((key) => LEGACY_PREFIX.test(key)))
    move(storage, key, key.replace(LEGACY_PREFIX, "tsundo"));
}

/**
 * Preferences and the session used to belong to the only account there was.
 * The preferences go to that account. The session does not say whose it is,
 * so its user stays unknown until the server is asked. It also moves out of the
 * reach of any tab still running the old version, which would sync the one
 * database it knows with whoever signs in next: that tab signs itself out.
 */
export function migrateToUserScopes(storage: Storage): void {
  for (const key of keys(storage)) {
    const name =
      key === "tsundo.cachedSettings"
        ? "settings"
        : /^tsundo:(planned-sort|planned-order|list-view:.+)$/.exec(key)?.[1];
    if (name) move(storage, key, scopedKey(FIRST_USER_ID, name));
  }
  const token = storage.getItem("tsundo.authToken");
  if (token === null) return;
  if (token && storage.getItem(SESSION_KEY) === null)
    storage.setItem(SESSION_KEY, JSON.stringify({ token, userId: null }));
  storage.removeItem("tsundo.authToken");
}

function keys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i)!);
}

/** Never overwrites a value already stored under the new key. */
function move(storage: Storage, from: string, to: string): void {
  const value = storage.getItem(from);
  if (value !== null && storage.getItem(to) === null) {
    storage.setItem(to, value);
  }
  storage.removeItem(from);
}

try {
  migrateLegacyStorage(localStorage);
  migrateToUserScopes(localStorage);
} catch {
  // Storage can be unavailable (private mode, blocked site data); nothing to move.
}
