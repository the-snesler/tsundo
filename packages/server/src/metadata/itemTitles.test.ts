import BetterSqlite3 from "better-sqlite3";
import { Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaType, ReplicatedLibraryItem } from "@tsundo/shared";
import { runMigrations } from "../db/migrations.js";
import { initSequence } from "../db/sequence.js";
import type { Database } from "../db/types.js";
import { libraryItemDocToRow, libraryItemRowToDoc } from "../sync/row.js";
import { onChange, type SyncEvent } from "../sync/stream.js";
import {
  cachedItemTitles,
  MAX_TITLE_FETCHES_PER_MEDIUM,
  runItemTitlePass,
  type TitleSource,
} from "./itemTitles.js";

let database: Kysely<Database>;

beforeEach(async () => {
  database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
  });
  await runMigrations(database);
  initSequence("library_items", 100);
});

afterEach(async () => {
  await database.destroy();
});

async function own(
  id: string,
  { title = "", deleted = false, seq = 1 } = {},
): Promise<void> {
  const [mediaType, sourceId] = id.split(":") as [MediaType, string];
  const doc: ReplicatedLibraryItem = {
    id,
    mediaType,
    sourceId,
    title,
    status: "finished",
    progressFormat: "percent",
    progressValue: null,
    platforms: [],
    storefront: null,
    rating: null,
    excitement: null,
    completions: [],
    notes: "",
    watchedEpisodes: {},
    activity: [],
    addedAt: 1,
    updatedAt: 5,
    _deleted: deleted,
  };
  await database
    .insertInto("library_items")
    .values(libraryItemDocToRow("u1", doc, seq))
    .execute();
}

const cacheGame = (id: number, name: string) =>
  sql`INSERT INTO game_metadata (igdb_id, name, genres, platforms, fetched_at)
    VALUES (${id}, ${name}, '[]', '[]', 1)`.execute(database);
const cacheBook = (id: number, name: string) =>
  sql`INSERT INTO book_metadata (goodreads_id, name, fetched_at)
    VALUES (${id}, ${name}, 1)`.execute(database);

async function items() {
  const rows = await database
    .selectFrom("library_items")
    .selectAll()
    .orderBy("id")
    .execute();
  return rows.map((row) => ({ ...libraryItemRowToDoc(row), seq: row.seq }));
}

/** A medium whose cache fill caches the names in `names`, recording calls. */
function source(
  mediaType: MediaType,
  names: Record<number, string>,
): TitleSource & { calls: number[][] } {
  const calls: number[][] = [];
  return {
    mediaType,
    calls,
    async fetchMissingCards(_database, ids) {
      calls.push(ids);
      for (const id of ids) {
        if (!names[id]) continue;
        if (mediaType === "game") await cacheGame(id, names[id]);
        else await cacheBook(id, names[id]);
      }
    },
  };
}

describe("cachedItemTitles", () => {
  it("reads cached names per medium, trimmed, skipping unknown ids", async () => {
    await cacheGame(1, " Hades ");
    await cacheBook(1, "Dune");

    const titles = await cachedItemTitles(database, [
      { mediaType: "game", sourceId: "1" },
      { mediaType: "book", sourceId: "1" },
      { mediaType: "movie", sourceId: "1" },
      { mediaType: "game", sourceId: "not-a-number" },
    ]);

    expect(Object.fromEntries(titles)).toEqual({
      "game:1": "Hades",
      "book:1": "Dune",
    });
  });
});

describe("runItemTitlePass", () => {
  it("titles items from the cache, then from fetched cards, without touching updatedAt", async () => {
    await own("game:1");
    await own("game:2");
    await own("book:3", { title: "Kept" });
    await own("game:4", { deleted: true });
    await cacheGame(1, "Hades");
    const games = source("game", { 2: "Celeste", 4: "Gone" });
    const events: SyncEvent[] = [];
    const stop = onChange("library_items", "u1", (event) => events.push(event));
    try {
      expect(await runItemTitlePass(database, [games], { now: 1000 })).toBe(2);
    } finally {
      stop();
    }

    // Only the uncached, live item went upstream.
    expect(games.calls).toEqual([[2]]);
    expect(
      (await items()).map(({ id, title, updatedAt, seq }) => ({
        id,
        title,
        updatedAt,
        seq,
      })),
    ).toEqual([
      { id: "book:3", title: "Kept", updatedAt: 5, seq: 1 },
      { id: "game:1", title: "Hades", updatedAt: 5, seq: 101 },
      { id: "game:2", title: "Celeste", updatedAt: 5, seq: 102 },
      { id: "game:4", title: "", updatedAt: 5, seq: 1 },
    ]);
    expect(events).toHaveLength(1);
    expect(events[0].checkpoint).toEqual({ seq: 102 });
    const documents = events[0].documents as ReplicatedLibraryItem[];
    expect(documents.map((doc) => doc.title)).toEqual(["Hades", "Celeste"]);
  });

  it("bounds upstream fetches per pass and rests ids upstream could not resolve", async () => {
    const count = MAX_TITLE_FETCHES_PER_MEDIUM + 5;
    for (let id = 1; id <= count; id++) await own(`book:${id}`);
    // The first batch is gone upstream; only later ids resolve.
    const names: Record<number, string> = {};
    for (let id = MAX_TITLE_FETCHES_PER_MEDIUM + 1; id <= count; id++)
      names[id] = `Book ${id}`;
    const books = source("book", names);
    const attempts = new Map<string, number>();
    const hour = 60 * 60 * 1000;

    expect(
      await runItemTitlePass(database, [books], { now: hour, attempts }),
    ).toBe(0);
    expect(books.calls[0]).toHaveLength(MAX_TITLE_FETCHES_PER_MEDIUM);

    // An hour later the failed ids rest, so the rest get their turn.
    expect(
      await runItemTitlePass(database, [books], { now: 2 * hour, attempts }),
    ).toBe(5);
    expect(books.calls[1]).toEqual([26, 27, 28, 29, 30]);

    // Nothing left to try until the failures' day is up.
    await runItemTitlePass(database, [books], { now: 3 * hour, attempts });
    expect(books.calls).toHaveLength(2);
    await runItemTitlePass(database, [books], { now: 26 * hour, attempts });
    expect(books.calls[2]).toHaveLength(MAX_TITLE_FETCHES_PER_MEDIUM);
  });

  it("keeps going when a medium is unreachable", async () => {
    await own("game:1");
    await own("book:2");
    const broken: TitleSource = {
      mediaType: "game",
      fetchMissingCards: async () => {
        throw new Error("IGDB down");
      },
    };
    const books = source("book", { 2: "Dune" });

    expect(await runItemTitlePass(database, [broken, books])).toBe(1);
    expect((await items()).map((doc) => doc.title)).toEqual(["Dune", ""]);
  });
});
