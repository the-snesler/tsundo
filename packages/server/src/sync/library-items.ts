import {
  libraryItemDocSchema,
  type ReplicatedLibraryItem,
} from "@tsundo/shared";
import { db } from "../db/index.js";
import { cachedItemTitles } from "../metadata/itemTitles.js";
import type { SyncCollection } from "./collection.js";
import { libraryItemRowToDoc, upsertLibraryItem } from "./row.js";

/** The library_items collection wired into the generic pull/push orchestration. */
export const libraryItemsSync: SyncCollection<ReplicatedLibraryItem> = {
  name: "library_items",

  parse(input) {
    return libraryItemDocSchema.parse(input);
  },

  // A client that does not know an item's title (one migrated to schema
  // v11 before its titles arrived, an old CSV, an older client) pushes "".
  // Keep the stored title, or fill one from the metadata cache, so a push
  // never blanks a known title.
  async prepare(doc, master) {
    if (doc.title) return doc;
    const title =
      master?.title || (await cachedItemTitles(db, [doc])).get(doc.id);
    return title ? { ...doc, title } : doc;
  },

  async fetchSince(userId, sinceSeq, limit) {
    const rows = await db
      .selectFrom("library_items")
      .selectAll()
      .where("user_id", "=", userId)
      .where("seq", ">", sinceSeq)
      .orderBy("seq", "asc")
      .limit(limit)
      .execute();
    return rows.map((row) => ({ doc: libraryItemRowToDoc(row), seq: row.seq }));
  },

  async fetchById(userId, id) {
    const existing = await db
      .selectFrom("library_items")
      .selectAll()
      .where("user_id", "=", userId)
      .where("id", "=", id)
      .executeTakeFirst();
    return existing ? libraryItemRowToDoc(existing) : null;
  },

  upsert(userId, doc, seq) {
    return upsertLibraryItem(db, userId, doc, seq);
  },
};
