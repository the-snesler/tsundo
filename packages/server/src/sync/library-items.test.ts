import { sql } from "kysely";
import { beforeAll, describe, expect, it } from "vitest";
import type { ReplicatedLibraryItem } from "@tsundo/shared";
import type * as LibraryItemsSyncModule from "./library-items.js";

// `db/index.ts` builds the Kysely singleton at import time from
// DATABASE_URL, and static ESM imports hoist above this assignment — so
// everything that transitively pulls in `db/index.js` (including the sync
// module under test) must be imported dynamically, after this line runs.
// (type-only imports above are erased at compile time and have no runtime
// side effects, so they don't trigger the early `db/index.js` load.)
process.env.DATABASE_URL = "sqlite://:memory:";

let sync: typeof LibraryItemsSyncModule;

beforeAll(async () => {
  const dbModule = await import("../db/index.js");
  await dbModule.initDb();
  sync = await import("./library-items.js");
});

const base: ReplicatedLibraryItem = {
  id: "tv:1396",
  mediaType: "tv",
  sourceId: "1396",
  title: "Breaking Bad",
  status: "active",
  progressFormat: "percent",
  progressValue: null,
  addedAt: 1,
  updatedAt: 10,
  platforms: [],
  rating: null,
  excitement: null,
  storefront: null,
  completions: [],
  notes: "",
  watchedEpisodes: {},
  activity: [],
  _deleted: false,
};

describe("libraryItemsSync", () => {
  it("inserts a new document and reads it back unchanged", async () => {
    await sync.libraryItemsSync.upsert("u1", base, 1);

    const found = await sync.libraryItemsSync.fetchById("u1", "tv:1396");

    expect(found).toEqual(base);
  });

  it("persists watchedEpisodes on the UPDATE path (regression: doUpdateSet once omitted watched_episodes)", async () => {
    const withEpisodes: ReplicatedLibraryItem = {
      ...base,
      watchedEpisodes: { s1e1: "2024-01-01", s1e2: "2024-01-02" },
      updatedAt: base.updatedAt + 1,
    };

    await sync.libraryItemsSync.upsert("u1", withEpisodes, 2);

    const found = await sync.libraryItemsSync.fetchById("u1", "tv:1396");

    expect(found?.watchedEpisodes).toEqual({
      s1e1: "2024-01-01",
      s1e2: "2024-01-02",
    });
  });

  it("persists every mutable field on update, including a soft delete", async () => {
    const updated: ReplicatedLibraryItem = {
      ...base,
      status: "completed",
      rating: 4.5,
      excitement: 3,
      notes: "rewatched season 1",
      activity: [{ id: "event", at: 12, changes: { status: "completed" } }],
      progressValue: 50,
      completions: ["2024-01-02"],
      platforms: ["Netflix"],
      watchedEpisodes: { s1e1: "2024-01-01", s1e2: "2024-01-02" },
      updatedAt: base.updatedAt + 2,
      _deleted: true,
    };

    await sync.libraryItemsSync.upsert("u1", updated, 3);

    const found = await sync.libraryItemsSync.fetchById("u1", "tv:1396");

    expect(found).toEqual(updated);
  });

  it("prepare keeps a known title when a push carries none", async () => {
    const prepared = await sync.libraryItemsSync.prepare!(
      { ...base, title: "", updatedAt: 99 },
      base,
    );

    expect(prepared).toEqual({ ...base, updatedAt: 99 });
  });

  it("prepare fills an unknown title from the metadata cache", async () => {
    const { db } = await import("../db/index.js");
    await sql`INSERT INTO tv_metadata (tmdb_id, name, fetched_at)
      VALUES (1399, 'Game of Thrones', 1)`.execute(db);
    const doc = { ...base, id: "tv:1399", sourceId: "1399", title: "" };

    expect(await sync.libraryItemsSync.prepare!(doc, null)).toEqual({
      ...doc,
      title: "Game of Thrones",
    });
    // Nothing cached: stays unknown for the title pass.
    const uncached = { ...base, id: "tv:1", sourceId: "1", title: "" };
    expect(await sync.libraryItemsSync.prepare!(uncached, null)).toBe(uncached);
  });

  it("prepare keeps a title the client sent", async () => {
    const doc = { ...base, title: "Breaking Bad (2008)" };

    expect(await sync.libraryItemsSync.prepare!(doc, base)).toBe(doc);
  });

  it("fetchSince replaces rather than appends, and excludes rows at/before the cursor", async () => {
    const sinceStart = await sync.libraryItemsSync.fetchSince("u1", 0, 10);
    const matching = sinceStart.filter((entry) => entry.doc.id === "tv:1396");

    expect(matching).toHaveLength(1);
    expect(matching[0]?.seq).toBe(3);

    const sinceLatest = await sync.libraryItemsSync.fetchSince("u1", 3, 10);

    expect(sinceLatest).toEqual([]);
  });
});
