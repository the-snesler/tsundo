import type { UserPreferences, UserSettings } from "@tsundo/shared";
import { authFetch } from "./auth";

export async function getSettings(): Promise<UserSettings> {
  const res = await authFetch("/api/settings");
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
