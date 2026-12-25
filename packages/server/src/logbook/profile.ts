import {
  PROFILE_ENTRY_LIMIT,
  type PublicLogbookEntry,
  type PublicProfileResponse,
} from "@tsundo/shared";
import type { Hono } from "hono";
import type { Kysely } from "kysely";
import { usernameKey } from "../auth/accounts.js";
import { db as defaultDb } from "../db/index.js";
import type { Database } from "../db/types.js";
import { createRateLimit, PUBLIC_API_PREFIX } from "../security.js";
import { dayFormatter, readPublicLogbook } from "./feed.js";

const ENTRIES_TTL_MS = 60_000;
const MAX_CACHED = 100;

/**
 * Mount before the session gate: a public profile needs no session. Its
 * address is guessable, so a name nobody has, a user without a feed and a
 * hidden profile all get the same answer.
 *
 * Reading a logbook means reading the whole library, so entries are kept for a
 * minute. They are kept here rather than by the browser or a proxy (as the
 * feed's are) so that whether the profile is public is checked every time, and
 * hiding it works at once.
 */
export function registerProfileRoutes(
  app: Hono,
  database: Kysely<Database> = defaultDb,
  options: { trustProxy?: boolean } = {},
): void {
  const checkLimit = createRateLimit({
    limit: 60,
    trustProxy: options.trustProxy,
  });
  const cache = new Map<
    string,
    { expiresAt: number; entries: Promise<PublicLogbookEntry[]> }
  >();
  const readEntries = (userId: string, timeZone: string) => {
    const key = `${userId} ${timeZone}`;
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.entries;
    const entries = readPublicLogbook(database, userId, {
      timeZone,
      limit: PROFILE_ENTRY_LIMIT,
    });
    // Deleting first moves the key to the end, so the first is the oldest.
    cache.delete(key);
    cache.set(key, { expiresAt: Date.now() + ENTRIES_TTL_MS, entries });
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    entries.catch(() => cache.delete(key));
    return entries;
  };

  app.get(`${PUBLIC_API_PREFIX}profile/:username`, async (c) => {
    const limited = checkLimit(c);
    if (limited) return limited;
    c.header("Cache-Control", "no-store");
    // Before the lookup, so a bad zone says nothing about the user.
    const timeZone = c.req.query("tz") || "UTC";
    if (!dayFormatter(timeZone))
      return c.json({ error: "tz must be an IANA time zone" }, 400);

    const user = await database
      .selectFrom("users")
      .innerJoin("logbook_feed", "logbook_feed.user_id", "users.id")
      .select(["users.id", "users.username"])
      .where("username_key", "=", usernameKey(c.req.param("username").trim()))
      .where("profile_enabled", "=", 1)
      .executeTakeFirst();
    if (!user) return c.json({ error: "Not found" }, 404);
    return c.json({
      username: user.username,
      entries: await readEntries(user.id, timeZone),
    } satisfies PublicProfileResponse);
  });
}
