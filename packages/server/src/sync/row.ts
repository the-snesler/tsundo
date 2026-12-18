import type { ReplicatedLibraryItem } from "@tsundo/shared";
import type { LibraryItemsTable } from "../db/types.js";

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
  doc: ReplicatedLibraryItem,
  seq: number,
): LibraryItemsTable {
  return {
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
