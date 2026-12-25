import type { ReplicatedLibraryItem } from "@tsundo/shared";
import type { Kysely } from "kysely";
import type { Database, LibraryItemsTable } from "../db/types.js";

/** SQLite row → replication wire document, for library items. */
export function libraryItemRowToDoc(
  row: LibraryItemsTable,
): ReplicatedLibraryItem {
  return {
    id: row.id,
    mediaType: row.media_type as ReplicatedLibraryItem["mediaType"],
    sourceId: row.source_id,
    title: row.title,
    status: row.status as ReplicatedLibraryItem["status"],
    progressFormat:
      row.progress_format as ReplicatedLibraryItem["progressFormat"],
    progressValue: row.progress_value,
    addedAt: row.added_at,
    updatedAt: row.updated_at,
    platforms: JSON.parse(row.platforms) as string[],
    rating: row.rating,
    excitement: row.excitement,
    storefront: row.storefront as ReplicatedLibraryItem["storefront"],
    completions: JSON.parse(row.completions) as string[],
    notes: row.notes,
    activity: JSON.parse(row.activity),
    watchedEpisodes: JSON.parse(row.watched_episodes) as Record<string, string>,
    _deleted: row.deleted === 1,
  };
}

/** Replication wire document → SQLite row, for library items. */
export function libraryItemDocToRow(
  userId: string,
  doc: ReplicatedLibraryItem,
  seq: number,
): LibraryItemsTable {
  return {
    user_id: userId,
    id: doc.id,
    media_type: doc.mediaType,
    source_id: doc.sourceId,
    title: doc.title,
    status: doc.status,
    progress_format: doc.progressFormat,
    progress_value: doc.progressValue,
    added_at: doc.addedAt,
    updated_at: doc.updatedAt,
    platforms: JSON.stringify(doc.platforms),
    rating: doc.rating,
    excitement: doc.excitement,
    storefront: doc.storefront,
    completions: JSON.stringify(doc.completions),
    notes: doc.notes,
    activity: JSON.stringify(doc.activity),
    watched_episodes: JSON.stringify(doc.watchedEpisodes),
    seq,
    deleted: doc._deleted ? 1 : 0,
  };
}

/**
 * Inserts or replaces a user's copy of an item at the given seq. Every
 * whole-document write goes through here, so the conflict target always names
 * the user and an update can never change whose row it is.
 */
export async function upsertLibraryItem(
  database: Kysely<Database>,
  userId: string,
  doc: ReplicatedLibraryItem,
  seq: number,
): Promise<void> {
  const { user_id, id, ...fields } = libraryItemDocToRow(userId, doc, seq);
  await database
    .insertInto("library_items")
    .values({ user_id, id, ...fields })
    .onConflict((oc) => oc.columns(["user_id", "id"]).doUpdateSet(fields))
    .execute();
}
