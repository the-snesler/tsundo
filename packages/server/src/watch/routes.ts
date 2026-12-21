import {
  localeRegion,
  parseRegion,
  type WatchAvailability,
} from "@tsundo/shared";
import type { Hono } from "hono";
import type { Kysely } from "kysely";
import { db as defaultDb } from "../db/index.js";
import type { Database } from "../db/types.js";
import type { WatchMediaType, WatchTarget } from "../justwatch/client.js";
import {
  metadataRevalidator,
  type Revalidator,
} from "../metadata/revalidate.js";
import { fetchWatchAvailability } from "./fetch.js";

type FetchWatch = typeof fetchWatchAvailability;

/** The region for requests that don't name one: the server's own locale
 *  (from LANG/LC_ALL via ICU), else the US. */
export function serverRegion(
  locale = Intl.DateTimeFormat().resolvedOptions().locale,
): string {
  return localeRegion(locale) ?? "US";
}

const ROUTES: readonly [WatchMediaType, string][] = [
  ["movie", "/api/movies"],
  ["tv", "/api/tv"],
];

/**
 * `GET /api/{movies,tv}/by-id/:id/watch?region=` — where to watch a title in
 * one region (the client sends its browser's; without one, the server's).
 * Cache-first against `watch_availability`, stale-while-revalidate like
 * the other metadata routes, so JustWatch sees one call per title and
 * region a day at most.
 */
export function registerWatchRoutes(
  app: Hono,
  database: Kysely<Database> = defaultDb,
  fetchWatch: FetchWatch = fetchWatchAvailability,
  revalidator: Revalidator = metadataRevalidator,
  defaultRegion: string = serverRegion(),
): void {
  const key = (t: WatchTarget) => `${t.mediaType}:${t.tmdbId}:${t.region}`;
  // Cold fetches of one target share a request, so a double-mounted
  // detail screen never searches JustWatch twice.
  const loading = new Map<string, Promise<WatchAvailability | null>>();
  const load = (target: WatchTarget) => {
    let pending = loading.get(key(target));
    if (!pending) {
      pending = refreshWatch(database, fetchWatch, target).finally(() =>
        loading.delete(key(target)),
      );
      loading.set(key(target), pending);
    }
    return pending;
  };

  for (const [mediaType, prefix] of ROUTES) {
    app.get(`${prefix}/by-id/:id/watch`, async (c) => {
      const tmdbId = Number(c.req.param("id"));
      if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) {
        return c.json({ error: "invalid id" }, 400);
      }
      const requested = c.req.query("region");
      const region = requested ? parseRegion(requested) : defaultRegion;
      if (!region) return c.json({ error: "invalid region" }, 400);
      const target: WatchTarget = { mediaType, tmdbId, region };

      const cached = await database
        .selectFrom("watch_availability")
        .select(["data", "expires_at"])
        .where("media_type", "=", mediaType)
        .where("tmdb_id", "=", tmdbId)
        .where("region", "=", region)
        .executeTakeFirst();
      if (cached) {
        // A failed refetch, or a title TMDB no longer has, keeps the stale
        // copy in place.
        if (cached.expires_at <= Date.now()) {
          revalidator.refresh(
            "/api/watch",
            [target],
            (t) => `/api/watch/${key(t)}`,
            () => refreshWatch(database, fetchWatch, target),
          );
        }
        return c.json(JSON.parse(cached.data) as WatchAvailability);
      }

      const availability = await load(target);
      if (!availability) return c.json({ error: "not found" }, 404);
      return c.json(availability);
    });
  }
}

async function refreshWatch(
  database: Kysely<Database>,
  fetchWatch: FetchWatch,
  target: WatchTarget,
): Promise<WatchAvailability | null> {
  const known = await database
    .selectFrom("watch_availability")
    .select("justwatch_id")
    .where("media_type", "=", target.mediaType)
    .where("tmdb_id", "=", target.tmdbId)
    .where("justwatch_id", "is not", null)
    .executeTakeFirst();
  const card = await database
    .selectFrom(target.mediaType === "movie" ? "movie_metadata" : "tv_metadata")
    .select("name")
    .where("tmdb_id", "=", target.tmdbId)
    .executeTakeFirst();

  const result = await fetchWatch(target, {
    justWatchId: known?.justwatch_id ?? null,
    name: card?.name ?? null,
  });
  if (!result) return null;

  const now = Date.now();
  const row = {
    media_type: target.mediaType,
    tmdb_id: target.tmdbId,
    region: target.region,
    justwatch_id: result.justWatchId,
    data: JSON.stringify(result.availability),
    fetched_at: now,
    expires_at: now + result.ttlMs,
  };
  await database
    .insertInto("watch_availability")
    .values(row)
    .onConflict((oc) =>
      oc.columns(["media_type", "tmdb_id", "region"]).doUpdateSet({
        justwatch_id: row.justwatch_id,
        data: row.data,
        fetched_at: row.fetched_at,
        expires_at: row.expires_at,
      }),
    )
    .execute();
  return result.availability;
}
