import { itemTitle, type LibraryItem, type MediaType } from "@tsundo/shared";
import type { Kysely } from "kysely";
import { nextRev } from "../db/sequence.js";
import type { Database } from "../db/types.js";
import { libraryItemRowToDoc } from "../sync/row.js";
import { emitChanges, type Change } from "../sync/stream.js";
import { withCollectionWriteLock } from "../sync/writeQueue.js";

/**
 * Fills `LibraryItem.title`, the title snapshot each item carries so it
 * never renders as a bare id before its card is cached. Pushes, imports and
 * migration 29 fill it from what they already know; this module covers the
 * rest from the server's metadata cache.
 */

type ItemRef = Pick<LibraryItem, "mediaType" | "sourceId">;

/** SQLite's bound-parameter limit is far higher; this keeps queries small. */
const LOOKUP_CHUNK = 500;

/** Upstream lookups per medium per pass, as for the release refresh:
 *  Goodreads paces itself at about a second per book. */
export const MAX_TITLE_FETCHES_PER_MEDIUM = 25;

/** An id that upstream could not resolve waits this long before the pass
 *  tries it again, so a few removed titles never starve the rest. */
const RETRY_MS = 24 * 60 * 60 * 1000;

/**
 * Card names already cached for `refs`, keyed by item id (`game:1942`).
 * Reads the metadata tables only, never upstream, regardless of freshness:
 * any cached name beats none.
 */
export async function cachedItemTitles(
  database: Kysely<Database>,
  refs: readonly ItemRef[],
): Promise<Map<string, string>> {
  const idsByType = new Map<MediaType, number[]>();
  for (const { mediaType, sourceId } of refs) {
    const id = Number(sourceId);
    if (!Number.isInteger(id)) continue;
    const ids = idsByType.get(mediaType) ?? [];
    ids.push(id);
    idsByType.set(mediaType, ids);
  }
  const lookup: Record<
    MediaType,
    (ids: number[]) => Promise<{ id: number; name: string }[]>
  > = {
    game: (ids) =>
      database
        .selectFrom("game_metadata")
        .select(["igdb_id as id", "name"])
        .where("igdb_id", "in", ids)
        .execute(),
    movie: (ids) =>
      database
        .selectFrom("movie_metadata")
        .select(["tmdb_id as id", "name"])
        .where("tmdb_id", "in", ids)
        .execute(),
    tv: (ids) =>
      database
        .selectFrom("tv_metadata")
        .select(["tmdb_id as id", "name"])
        .where("tmdb_id", "in", ids)
        .execute(),
    book: (ids) =>
      database
        .selectFrom("book_metadata")
        .select(["goodreads_id as id", "name"])
        .where("goodreads_id", "in", ids)
        .execute(),
  };
  const titles = new Map<string, string>();
  for (const [mediaType, ids] of idsByType) {
    const unique = [...new Set(ids)];
    for (let start = 0; start < unique.length; start += LOOKUP_CHUNK) {
      const rows = await lookup[mediaType](
        unique.slice(start, start + LOOKUP_CHUNK),
      );
      for (const row of rows) {
        const title = itemTitle(row.name);
        if (title) titles.set(`${mediaType}:${row.id}`, title);
      }
    }
  }
  return titles;
}

/**
 * Writes `titles` (keyed by item id) to every user's items that still have
 * none. A title is not a user
 * edit, so `updatedAt` stays put; each written item takes a new seq and is
 * broadcast, so every device receives it. Returns how many were written.
 */
export async function writeItemTitles(
  database: Kysely<Database>,
  titles: ReadonlyMap<string, string>,
): Promise<number> {
  if (titles.size === 0) return 0;
  const written: Change[] = [];
  await withCollectionWriteLock("library_items", async () => {
    await database.transaction().execute(async (trx) => {
      // Read under the lock: a push may have titled some meanwhile.
      const rows = await trx
        .selectFrom("library_items")
        .selectAll()
        .where("deleted", "=", 0)
        .where("title", "=", "")
        .orderBy("seq")
        .execute();
      for (const row of rows) {
        const title = titles.get(row.id);
        if (!title) continue;
        const seq = nextRev("library_items");
        await trx
          .updateTable("library_items")
          .set({ title, seq })
          .where("user_id", "=", row.user_id)
          .where("id", "=", row.id)
          .execute();
        written.push({
          userId: row.user_id,
          doc: { ...libraryItemRowToDoc(row), title },
          seq,
        });
      }
    });
    emitChanges("library_items", written);
  });
  return written.length;
}

/** One medium's cache-fill path, for titles no cached card can supply. */
export interface TitleSource {
  mediaType: MediaType;
  fetchMissingCards(
    database: Kysely<Database>,
    ids: number[],
  ): Promise<unknown>;
}

/** When each `mediaType:sourceId` was last fetched for a title. */
const lastAttempts = new Map<string, number>();

/**
 * Titles every user's live items that have none: from the metadata cache first,
 * then by fetching missing cards through each medium's normal cache-fill
 * path, a bounded batch per medium per pass. Ids upstream could not
 * resolve rest for a day. Returns how many items were titled.
 */
export async function runItemTitlePass(
  database: Kysely<Database>,
  sources: readonly TitleSource[],
  {
    now = Date.now(),
    shouldStop = () => false,
    attempts = lastAttempts,
  }: {
    now?: number;
    shouldStop?: () => boolean;
    attempts?: Map<string, number>;
  } = {},
): Promise<number> {
  const rows = await database
    .selectFrom("library_items")
    // One row per title, however many users own it.
    .distinct()
    .select(["id", "media_type", "source_id"])
    .where("deleted", "=", 0)
    .where("title", "=", "")
    .execute();
  if (rows.length === 0) return 0;
  const refs = rows.map((row) => ({
    mediaType: row.media_type as MediaType,
    sourceId: row.source_id,
  }));

  let titles = await cachedItemTitles(database, refs);
  let fetched = false;
  for (const source of sources) {
    if (shouldStop()) break;
    const resting = (id: string) => {
      const last = attempts.get(id);
      return last !== undefined && last > now - RETRY_MS;
    };
    const due = rows
      .filter(
        (row) =>
          row.media_type === source.mediaType &&
          !titles.has(row.id) &&
          !resting(row.id),
      )
      .map((row) => ({ id: row.id, sourceId: Number(row.source_id) }))
      .filter(({ sourceId }) => Number.isInteger(sourceId) && sourceId > 0)
      .sort((a, b) => a.sourceId - b.sourceId)
      .slice(0, MAX_TITLE_FETCHES_PER_MEDIUM);
    if (due.length === 0) continue;
    for (const { id } of due) attempts.set(id, now);
    try {
      await source.fetchMissingCards(
        database,
        due.map(({ sourceId }) => sourceId),
      );
      fetched = true;
    } catch {
      // The medium is unreachable; its ids rest like any other failure.
    }
  }
  if (fetched) titles = await cachedItemTitles(database, refs);
  for (const id of titles.keys()) attempts.delete(id);
  return writeItemTitles(database, titles);
}
