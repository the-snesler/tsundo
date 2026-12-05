import type { Kysely } from "kysely";
import type { Database } from "../db/types.js";

/**
 * The generic metadata-cache route contract. Every medium (games, movies,
 * tv, books) exposes the same three routes — search, cache-first batch
 * lookup by id, and single-item detail fetch with TTL-based refresh — so
 * `registerMetadataRoutes` (./routes.ts) owns that shared HTTP shape while
 * each medium keeps its table-specific SQL, upstream client calls, and
 * DTO<->row mapping in its own descriptor (games/routes.ts, movies/routes.ts,
 * tv/routes.ts, books/routes.ts).
 */

/** A cached card plus the epoch-ms it was last (re)fetched, for TTL comparison. */
export interface CachedCard<TCard> {
  card: TCard;
  fetchedAt: number;
}

/** A cached detail plus its detail-tier fetch time; null means never fetched. */
export interface CachedDetail<TDetail> {
  detail: TDetail;
  detailFetchedAt: number | null;
}

export interface MetadataCollection<
  TCard,
  TDetail extends TCard,
  TDetailKey = number,
  TSearch = unknown,
> {
  /** Route segment mounted under /api, e.g. "/api/games". */
  readonly basePath: string;

  /** Backs `GET :basePath/search?q=...`. */
  search(query: string): Promise<TSearch[]>;

  /** Extracts the numeric id from a card DTO, for keying batch results. */
  cardId(card: TCard): number;

  /**
   * The `covers/coverKeys.ts` key of a card's (or detail's) cover art, or
   * null when it has none. The registrar attaches the cached ThumbHash as
   * `coverHash` and queues unhashed covers in the background.
   */
  coverKey(card: TCard): string | null;

  /** Same for a search row. Search only reads hashes that already exist;
   *  it never queues work for the many results nobody adds. */
  searchCoverKey(result: TSearch): string | null;

  /**
   * Optional content-based expiry on top of the flat TTL: true when a row
   * fetched at `fetchedAt` is known-outdated by `now` (e.g. a TV card whose
   * "next episode" has since aired). Applied to both the card and detail
   * tiers, each with its own fetch time.
   */
  isExpired?(card: TCard, fetchedAt: number, now: number): boolean;

  /**
   * ISO days the card's release status hinges on (a game's first and
   * per-platform releases, a movie's release, a show's premiere, a book's
   * publication). Rows refresh daily in the month before one of them and
   * again once it passes (`releaseExpired` in ./freshness.ts), and the
   * release refresh worker uses them to pick which owned cards to keep warm.
   */
  releaseDays?(card: TCard): string[];

  /**
   * Rows already in the cache for the requested ids, regardless of
   * freshness — the registrar applies the TTL cutoff. Per-medium exclusions
   * (e.g. games' legacy null-slug rows) belong here: an id simply absent
   * from the returned map is treated as a cache miss.
   */
  fetchCachedCards(
    database: Kysely<Database>,
    ids: number[],
  ): Promise<Map<number, CachedCard<TCard>>>;

  /**
   * Fetches every missing id from upstream and upserts it into the cache.
   * Ids that fail or that upstream no longer knows are left out of the
   * result rather than failing the batch (see `fetchEach`); it throws only
   * when the source itself is unreachable. The registrar serves the stale
   * cached row for any id left out.
   */
  fetchMissingCards(
    database: Kysely<Database>,
    missingIds: number[],
  ): Promise<TCard[]>;

  /** Backs the single-item detail route (by numeric id, or by slug for games). */
  readonly detail: DetailRoute<TDetail, TDetailKey>;
}

export interface DetailRoute<TDetail, TDetailKey = number> {
  /** Path appended after basePath, e.g. "by-id/:id" or "by-slug/:slug". */
  readonly path: string;
  /** The Hono param name embedded in `path` (matches its `:name` segment). */
  readonly param: string;
  /** Validates the raw route param; `undefined` yields a 400 (invalid numeric ids). */
  parseKey(raw: string): TDetailKey | undefined;
  /** Cached detail for `key`, or null if the cache has none. */
  fetchCached(
    database: Kysely<Database>,
    key: TDetailKey,
  ): Promise<CachedDetail<TDetail> | null>;
  /** Upstream detail fetch; null signals not-found. Either a null or a
   *  throw falls back to the cached detail when one exists, else 404 / 500. */
  fetchFromSource(key: TDetailKey): Promise<TDetail | null>;
  /** Persists a freshly fetched detail into the cache. */
  upsert(database: Kysely<Database>, detail: TDetail): Promise<unknown>;
}
