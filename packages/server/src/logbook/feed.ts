import {
  groupEpisodes,
  isInstant,
  parseEpisodeKey,
  type LogEntry,
  type MediaType,
  type Moment,
  type PublicLogbookEntry,
} from "@tsundo/shared";
import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types.js";

const IGDB_COVER_BASE = "https://images.igdb.com/igdb/image/upload/t_cover_big";
const TMDB_POSTER_BASE = "https://image.tmdb.org/t/p/w342";

export const DEFAULT_LIMIT = 50;

/** Fallback titles for items whose card was never cached. */
const UNTITLED_NOUN: Record<MediaType, string> = {
  game: "game",
  movie: "movie",
  tv: "show",
  book: "book",
};
export const MAX_LIMIT = 200;

interface FeedItem {
  id: string;
  mediaType: MediaType;
  title: string;
  coverUrl: string | null;
  url: string | null;
  rating: number | null;
}

/** The title's page on its catalog, matching the app's detail-page links.
 *  IGDB pages are keyed by slug, so a game whose card was never cached (or
 *  predates slugs) has none; TMDB and Goodreads only need the id. */
export function sourceUrl(
  medium: MediaType,
  sourceId: string,
  slug?: string | null,
): string | null {
  switch (medium) {
    case "game":
      return slug
        ? `https://www.igdb.com/games/${encodeURIComponent(slug)}`
        : null;
    case "movie":
      return `https://www.themoviedb.org/movie/${encodeURIComponent(sourceId)}`;
    case "tv":
      return `https://www.themoviedb.org/tv/${encodeURIComponent(sourceId)}`;
    case "book":
      return `https://www.goodreads.com/book/show/${encodeURIComponent(sourceId)}`;
  }
}

/** A day formatter for an IANA zone, or null when the zone is unknown. */
export function dayFormatter(timeZone: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return null;
  }
}

/** The day `moment` falls on in the caller-supplied zone. The server never
 *  assumes its own zone is the user's (see the shared `Moment`): the zone
 *  comes from the request, defaulting to UTC. */
function momentDayIn(moment: Moment, format: Intl.DateTimeFormat): string {
  if (!isInstant(moment)) return moment;
  const parts = format.formatToParts(new Date(moment));
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Newest first. Within a day, timed entries precede day-only ones (when on
 *  that day a day-only entry happened is unknown), matching the app. Ties
 *  fall back to the item id so the order is stable between requests. */
function compareNewestFirst(
  a: LogEntry<FeedItem>,
  b: LogEntry<FeedItem>,
): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const ta = isInstant(a.moment) ? Date.parse(a.moment) : -Infinity;
  const tb = isInstant(b.moment) ? Date.parse(b.moment) : -Infinity;
  if (ta !== tb) return tb > ta ? 1 : -1;
  return a.item.id.localeCompare(b.item.id);
}

/**
 * A user's logbook as the Logbook screen shows it (completions, plus each
 * show's episodes collapsed per day), newest first. Reads only their items
 * and cached card metadata; never calls an upstream API. Notes, platforms
 * and every other library field stay private.
 */
export async function readPublicLogbook(
  database: Kysely<Database>,
  userId: string,
  {
    timeZone = "UTC",
    limit = DEFAULT_LIMIT,
    mediaType,
  }: { timeZone?: string; limit?: number; mediaType?: MediaType } = {},
): Promise<PublicLogbookEntry[]> {
  const format = dayFormatter(timeZone);
  if (!format) throw new RangeError(`Unknown time zone: ${timeZone}`);

  let query = database
    .selectFrom("library_items")
    .select([
      "id",
      "media_type",
      "source_id",
      "title",
      "rating",
      "completions",
      "watched_episodes",
    ])
    .where("user_id", "=", userId)
    .where("deleted", "=", 0);
  if (mediaType) query = query.where("media_type", "=", mediaType);
  const items = await query.execute();
  if (items.length === 0) return [];

  // Subqueries keep these cache reads scoped to the collection, not the
  // (much larger) search caches.
  const ownedIds = (medium: MediaType) =>
    database
      .selectFrom("library_items")
      .select(sql<number>`CAST(source_id AS INTEGER)`.as("source_id"))
      .where("user_id", "=", userId)
      .where("media_type", "=", medium)
      .where("deleted", "=", 0);
  const [games, movies, shows, books] = await Promise.all([
    database
      .selectFrom("game_metadata")
      .select(["igdb_id as id", "name", "cover_image_id as cover", "slug"])
      .where("igdb_id", "in", ownedIds("game"))
      .execute(),
    database
      .selectFrom("movie_metadata")
      .select(["tmdb_id as id", "name", "poster_path as cover"])
      .where("tmdb_id", "in", ownedIds("movie"))
      .execute(),
    database
      .selectFrom("tv_metadata")
      .select(["tmdb_id as id", "name", "poster_path as cover"])
      .where("tmdb_id", "in", ownedIds("tv"))
      .execute(),
    database
      .selectFrom("book_metadata")
      .select(["goodreads_id as id", "name", "cover_url as cover"])
      .where("goodreads_id", "in", ownedIds("book"))
      .execute(),
  ]);
  const cards: Record<
    MediaType,
    Map<string, { name: string; coverUrl: string | null; slug?: string | null }>
  > = {
    game: new Map(
      games.map((r) => [
        String(r.id),
        {
          name: r.name,
          coverUrl: r.cover ? `${IGDB_COVER_BASE}/${r.cover}.jpg` : null,
          slug: r.slug,
        },
      ]),
    ),
    movie: new Map(
      movies.map((r) => [
        String(r.id),
        {
          name: r.name,
          coverUrl: r.cover ? `${TMDB_POSTER_BASE}${r.cover}` : null,
        },
      ]),
    ),
    tv: new Map(
      shows.map((r) => [
        String(r.id),
        {
          name: r.name,
          coverUrl: r.cover ? `${TMDB_POSTER_BASE}${r.cover}` : null,
        },
      ]),
    ),
    book: new Map(
      books.map((r) => [String(r.id), { name: r.name, coverUrl: r.cover }]),
    ),
  };

  const entries: LogEntry<FeedItem>[] = [];
  for (const row of items) {
    const medium = row.media_type as MediaType;
    const card = cards[medium]?.get(row.source_id);
    const item: FeedItem = {
      id: row.id,
      mediaType: medium,
      title: card?.name || row.title || `Untitled ${UNTITLED_NOUN[medium]}`,
      coverUrl: card?.coverUrl ?? null,
      url: sourceUrl(medium, row.source_id, card?.slug),
      rating: row.rating,
    };
    for (const moment of JSON.parse(row.completions) as Moment[]) {
      entries.push({
        kind: "completion",
        date: momentDayIn(moment, format),
        moment,
        item,
      });
    }
    if (medium !== "tv") continue;
    const watched = JSON.parse(row.watched_episodes) as Record<string, Moment>;
    for (const [key, moment] of Object.entries(watched)) {
      if (moment === "") continue;
      entries.push({
        kind: "episode",
        date: momentDayIn(moment, format),
        moment,
        item,
        ...parseEpisodeKey(key),
      });
    }
  }
  entries.sort(compareNewestFirst);

  const out: PublicLogbookEntry[] = [];
  // A title can be completed more than once on the same day.
  const seen = new Map<string, number>();
  for (const entry of groupEpisodes(entries)) {
    if (out.length >= limit) break;
    const { item } = entry;
    const base = `${entry.kind}:${item.id}:${entry.date}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push({
      id: n ? `${base}:${n}` : base,
      kind: entry.kind,
      mediaType: item.mediaType,
      title: item.title,
      date: entry.date,
      at: isInstant(entry.moment) ? entry.moment : null,
      coverUrl: item.coverUrl,
      url: item.url,
      rating: item.rating,
      ...(entry.kind === "episodes"
        ? { episodes: entry.label, episodeCount: entry.episodes.length }
        : {}),
    });
  }
  return out;
}
