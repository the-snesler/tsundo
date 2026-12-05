import BetterSqlite3 from "better-sqlite3";
import { Hono } from "hono";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../db/migrations.js";
import type { Database } from "../db/types.js";
import type { CachedCard, MetadataCollection } from "./collection.js";
import { fetchEach } from "./fetchEach.js";
import { registerMetadataRoutes } from "./routes.js";

interface FakeCard {
  id: number;
  title: string;
}

const now = Date.now();
const FRESH = now;
const STALE = 0;

/** Ids upstream rejects; `down` makes every lookup throw. */
interface Upstream {
  failing: Set<number>;
  removed: Set<number>;
  down: boolean;
}

function fakeCollection(
  rows: Map<number, CachedCard<FakeCard>>,
  upstream: Upstream,
): MetadataCollection<FakeCard, FakeCard> {
  const fetchOne = async (id: number): Promise<FakeCard | null> => {
    if (upstream.down || upstream.failing.has(id)) {
      throw new Error(`upstream failed for ${id}`);
    }
    return upstream.removed.has(id) ? null : { id, title: `New ${id}` };
  };
  return {
    basePath: "/api/fake",
    search: async () => [],
    cardId: (card) => card.id,
    coverKey: () => null,
    searchCoverKey: () => null,
    fetchCachedCards: async (_db, ids) =>
      new Map([...rows].filter(([id]) => ids.includes(id))),
    fetchMissingCards: async (_db, ids) => {
      const cards = await fetchEach(ids, fetchOne);
      for (const card of cards) rows.set(card.id, { card, fetchedAt: now });
      return cards;
    },
    detail: {
      path: "by-id/:id",
      param: "id",
      parseKey: Number,
      fetchCached: async (_db, id) => {
        const row = rows.get(id);
        return row
          ? { detail: row.card, detailFetchedAt: row.fetchedAt }
          : null;
      },
      fetchFromSource: fetchOne,
      upsert: async (_db, card) => rows.set(card.id, { card, fetchedAt: now }),
    },
  };
}

function cached(id: number, fetchedAt: number): [number, CachedCard<FakeCard>] {
  return [id, { card: { id, title: `Old ${id}` }, fetchedAt }];
}

let database: Kysely<Database>;
let upstream: Upstream;
beforeEach(async () => {
  database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
  });
  await runMigrations(database);
  upstream = { failing: new Set(), removed: new Set(), down: false };
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await database.destroy();
});

function appWith(rows: [number, CachedCard<FakeCard>][]): Hono {
  const app = new Hono();
  registerMetadataRoutes(
    app,
    database,
    fakeCollection(new Map(rows), upstream),
  );
  return app;
}

async function titles(app: Hono, path: string): Promise<string[]> {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  return ((await res.json()) as FakeCard[]).map((card) => card.title);
}

describe("GET /api/<medium>?ids=", () => {
  it("refreshes stale rows and keeps a failing id from sinking the batch", async () => {
    upstream.failing.add(2);
    upstream.removed.add(3);
    const app = appWith([cached(1, STALE), cached(2, STALE), cached(3, STALE)]);
    expect(await titles(app, "/api/fake?ids=1,2,3,4")).toEqual([
      "New 1",
      "Old 2",
      "Old 3",
      "New 4",
    ]);
  });

  it("serves fresh and stale rows when upstream is down", async () => {
    upstream.down = true;
    const app = appWith([cached(1, FRESH), cached(2, STALE)]);
    expect(await titles(app, "/api/fake?ids=1,2,3")).toEqual([
      "Old 1",
      "Old 2",
    ]);
  });
});

describe("GET /api/<medium>/by-id/:id", () => {
  it("serves the stale detail when the refetch throws or finds nothing", async () => {
    upstream.failing.add(1);
    upstream.removed.add(2);
    const app = appWith([cached(1, STALE), cached(2, STALE)]);
    for (const id of [1, 2]) {
      const res = await app.request(`/api/fake/by-id/${id}`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as FakeCard).title).toBe(`Old ${id}`);
    }
  });

  it("still fails without a cached detail to fall back on", async () => {
    upstream.failing.add(1);
    upstream.removed.add(2);
    const app = appWith([]);
    expect((await app.request("/api/fake/by-id/1")).status).toBe(500);
    expect((await app.request("/api/fake/by-id/2")).status).toBe(404);
  });
});
