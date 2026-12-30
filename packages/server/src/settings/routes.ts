import {
  LIBRARY_THEMES,
  type LibraryTheme,
  type UserSettings,
} from "@tsundo/shared";
import type { Hono } from "hono";
import type { Kysely } from "kysely";
import { currentUserId } from "../auth/context.js";
import { db as defaultDb } from "../db/index.js";
import type { Database } from "../db/types.js";

export function registerSettingsRoutes(
  app: Hono,
  database: Kysely<Database> = defaultDb,
): void {
  app.get("/api/settings", async (c) => {
    const row = await getUserSettings(database, currentUserId(c));
    if (!row) return c.json({ error: "unknown user" }, 404);
    return c.json<UserSettings>(row);
  });

  app.patch("/api/settings", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body) return c.json({ error: "invalid JSON body" }, 400);

    const updates: {
      library_theme?: string;
      show_progress_bars?: number;
      separate_wishlist?: number;
    } = {};
    if ("libraryTheme" in body) {
      if (!isLibraryTheme(body.libraryTheme)) {
        return c.json({ error: "invalid libraryTheme" }, 400);
      }
      updates.library_theme = body.libraryTheme;
    }
    if ("showProgressBars" in body) {
      if (typeof body.showProgressBars !== "boolean") {
        return c.json({ error: "showProgressBars must be a boolean" }, 400);
      }
      updates.show_progress_bars = body.showProgressBars ? 1 : 0;
    }
    if ("separateWishlist" in body) {
      if (typeof body.separateWishlist !== "boolean") {
        return c.json({ error: "separateWishlist must be a boolean" }, 400);
      }
      updates.separate_wishlist = body.separateWishlist ? 1 : 0;
    }
    if (Object.keys(updates).length === 0) {
      return c.json({ error: "no settings to update" }, 400);
    }

    await database
      .updateTable("users")
      .set({ ...updates, updated_at: Date.now() })
      .where("id", "=", currentUserId(c))
      .execute();
    const row = await getUserSettings(database, currentUserId(c));
    if (!row) return c.json({ error: "unknown user" }, 404);
    return c.json<UserSettings>(row);
  });
}

async function getUserSettings(
  database: Kysely<Database>,
  userId: string,
): Promise<UserSettings | null> {
  const row = await database
    .selectFrom("users")
    .leftJoin("logbook_feed", "logbook_feed.user_id", "users.id")
    .select([
      "username",
      "library_theme",
      "show_progress_bars",
      "separate_wishlist",
      "profile_enabled",
    ])
    .where("users.id", "=", userId)
    .executeTakeFirst();
  return row
    ? {
        username: row.username,
        libraryTheme: row.library_theme as LibraryTheme,
        showProgressBars: row.show_progress_bars === 1,
        separateWishlist: row.separate_wishlist === 1,
        publicProfile: row.profile_enabled === 1,
      }
    : null;
}

function isLibraryTheme(value: unknown): value is LibraryTheme {
  return (
    typeof value === "string" &&
    (LIBRARY_THEMES as readonly string[]).includes(value)
  );
}
