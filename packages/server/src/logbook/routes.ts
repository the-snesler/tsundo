import {
  MEDIA_TYPES,
  type CreatedLogbookFeed,
  type LogbookFeedSettings,
  type MediaType,
  type PublicLogbookResponse,
} from "@tsundo/shared";
import type { Hono } from "hono";
import type { Kysely } from "kysely";
import { createHash, randomBytes } from "node:crypto";
import { currentUserId } from "../auth/context.js";
import { db as defaultDb } from "../db/index.js";
import type { Database } from "../db/types.js";
import { PUBLIC_API_PREFIX } from "../security.js";
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  dayFormatter,
  readPublicLogbook,
} from "./feed.js";

const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/**
 * Mount before the session gate: the random feed token is the credential.
 * Responds 404 for an unknown token and when the feed is off, so the URL
 * reveals nothing about whether a feed exists.
 */
export function registerLogbookFeedRoutes(
  app: Hono,
  database: Kysely<Database> = defaultDb,
): void {
  app.get(`${PUBLIC_API_PREFIX}logbook/:token`, async (c) => {
    const token = c.req.param("token");
    if (!/^[a-f0-9]{64}$/.test(token))
      return c.json({ error: "Not found" }, 404);
    const feed = await database
      .selectFrom("logbook_feed")
      .select("user_id")
      .where("token_hash", "=", hash(token))
      .executeTakeFirst();
    if (!feed) return c.json({ error: "Not found" }, 404);

    const timeZone = c.req.query("tz") || "UTC";
    if (!dayFormatter(timeZone))
      return c.json({ error: "tz must be an IANA time zone" }, 400);
    const rawLimit = c.req.query("limit");
    const limit = rawLimit === undefined ? DEFAULT_LIMIT : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
      return c.json(
        { error: `limit must be an integer from 1 to ${MAX_LIMIT}` },
        400,
      );
    const type = c.req.query("type");
    if (type !== undefined && !MEDIA_TYPES.includes(type as MediaType))
      return c.json(
        { error: `type must be one of ${MEDIA_TYPES.join(", ")}` },
        400,
      );

    const entries = await readPublicLogbook(database, feed.user_id, {
      timeZone,
      limit,
      mediaType: type as MediaType | undefined,
    });
    // Short shared caching: a personal site may hit this on every page view,
    // and a revoked URL stops working within five minutes.
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ entries } satisfies PublicLogbookResponse);
  });
}

/** All management routes must be mounted after the session gate. */
export function registerLogbookFeedSettingsRoutes(
  app: Hono,
  database: Kysely<Database> = defaultDb,
): void {
  app.get("/api/settings/logbook-feed", async (c) => {
    const row = await database
      .selectFrom("logbook_feed")
      .select(["created_at", "profile_enabled"])
      .where("user_id", "=", currentUserId(c))
      .executeTakeFirst();
    return c.json({
      enabled: !!row,
      createdAt: row?.created_at ?? null,
      profileEnabled: row?.profile_enabled === 1,
    } satisfies LogbookFeedSettings);
  });
  app.post("/api/settings/logbook-feed", async (c) => {
    const token = randomBytes(32).toString("hex");
    const createdAt = Date.now();
    const row = await database
      .insertInto("logbook_feed")
      .values({
        user_id: currentUserId(c),
        token_hash: hash(token),
        created_at: createdAt,
        profile_enabled: 1,
      })
      // A replacement URL leaves the profile as its owner set it.
      .onConflict((oc) =>
        oc
          .column("user_id")
          .doUpdateSet({ token_hash: hash(token), created_at: createdAt }),
      )
      .returning("profile_enabled")
      .executeTakeFirstOrThrow();
    c.header("Cache-Control", "no-store");
    return c.json({
      enabled: true,
      createdAt,
      profileEnabled: row.profile_enabled === 1,
      path: `${PUBLIC_API_PREFIX}logbook/${token}`,
    } satisfies CreatedLogbookFeed);
  });
  app.patch("/api/settings/logbook-feed", async (c) => {
    const body = await c.req
      .json<{ profileEnabled?: unknown } | null>()
      .catch(() => null);
    if (typeof body?.profileEnabled !== "boolean")
      return c.json({ error: "profileEnabled must be a boolean" }, 400);
    const row = await database
      .updateTable("logbook_feed")
      .set({ profile_enabled: body.profileEnabled ? 1 : 0 })
      .where("user_id", "=", currentUserId(c))
      .returning("created_at")
      .executeTakeFirst();
    if (!row) return c.json({ error: "Create a logbook feed first." }, 409);
    return c.json({
      enabled: true,
      createdAt: row.created_at,
      profileEnabled: body.profileEnabled,
    } satisfies LogbookFeedSettings);
  });
  app.delete("/api/settings/logbook-feed", async (c) => {
    await database
      .deleteFrom("logbook_feed")
      .where("user_id", "=", currentUserId(c))
      .execute();
    return c.json({
      enabled: false,
      createdAt: null,
      profileEnabled: false,
    } satisfies LogbookFeedSettings);
  });
}
