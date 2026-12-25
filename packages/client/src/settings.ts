import type { UserPreferences, UserSettings } from "@tsundo/shared";
import { authFetch } from "./auth";
import type { Session } from "./session";
import { scopedKey, type UserScope } from "./userScope";

export const GUEST_SETTINGS: UserSettings = {
  username: "Visitor",
  libraryTheme: "classic",
  showProgressBars: false,
  separateWishlist: false,
  publicProfile: false,
};

const cacheKey = (scope: UserScope) => scopedKey(scope, "settings");

/** The user's settings as last loaded in this browser, for offline starts. */
export function cachedSettings(scope: UserScope): UserSettings | null {
  try {
    const cached = localStorage.getItem(cacheKey(scope));
    // Spread over the defaults so a cache written before a preference
    // existed still yields a complete settings object.
    return cached
      ? { ...GUEST_SETTINGS, ...(JSON.parse(cached) as Partial<UserSettings>) }
      : null;
  } catch {
    return null;
  }
}

export function cacheSettings(scope: UserScope, settings: UserSettings): void {
  localStorage.setItem(cacheKey(scope), JSON.stringify(settings));
}

export async function getSettings(session: Session): Promise<UserSettings> {
  const res = await authFetch("/api/settings", {}, session);
  if (!res.ok) throw new Error(`settings failed: ${res.status}`);
  return res.json() as Promise<UserSettings>;
}

export async function updatePreferences(
  preferences: Partial<UserPreferences>,
): Promise<UserSettings> {
  const res = await authFetch("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(preferences),
  });
  if (!res.ok) throw new Error(`settings update failed: ${res.status}`);
  return res.json() as Promise<UserSettings>;
}
