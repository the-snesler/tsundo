import BetterSqlite3 from "better-sqlite3";
import { Hono } from "hono";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../db/migrations.js";
import type { Database } from "../db/types.js";
import type { CachedCard, MetadataCollection } from "./collection.js";
import { fetchEach } from "./fetchEach.js";
import { Revalidator } from "./revalidate.js";
import { registerMetadataRoutes } from "./routes.js";

interface FakeCard {
  id: number;
  title: string;
}

const now = Date.now();
const FRESH = now;
const STALE = 0;

/** Ids upstream rejects or no longer has; `down` makes every lookup throw;
 *  `gate`, when set, holds every lookup until it resolves. */
interface Upstream {
  failing: Set<number>;
  removed: Set<number>;
  down: boolean;
  gate: Promise<void> | null;
  calls: number[];
}

function fakeCollection(
  rows: Map<number, CachedCard<FakeCard>>,
  upstream: Upstream,
): MetadataCollection<FakeCard, FakeCard> {
  const fetchOne = async (id: number): Promise<FakeCard | null> => {
    upstream.calls.push(id);
    if (upstream.gate) await upstream.gate;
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
let revalidator: Revalidator;
beforeEach(async () => {
  database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
  });
  await runMigrations(database);
  upstream = {
    failing: new Set(),
    removed: new Set(),
    down: false,
    gate: null,
    calls: [],
  };
  revalidator = new Revalidator();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await revalidator.idle();
  vi.restoreAllMocks();
  await database.destroy();
});

function appWith(rows: [number, CachedCard<FakeCard>][]): Hono {
  const app = new Hono();
  registerMetadataRoutes(
    app,
    database,
    fakeCollection(new Map(rows), upstream),
    revalidator,
  );
  return app;
}

async function titles(app: Hono, path: string): Promise<string[]> {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  return ((await res.json()) as FakeCard[]).map((card) => card.title);
}

async function title(app: Hono, path: string): Promise<string> {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  return ((await res.json()) as FakeCard).title;
}

describe("GET /api/<medium>?ids=", () => {
  it("serves stale rows at once and refreshes them in the background", async () => {
    upstream.failing.add(2);
    upstream.removed.add(3);
    const app = appWith([
      cached(1, STALE),
      cached(2, STALE),
      cached(3, STALE),
      cached(5, FRESH),
    ]);
    expect(await titles(app, "/api/fake?ids=1,2,3,4,5")).toEqual([
      "Old 1",
      "Old 2",
      "Old 3",
      "New 4",
      "Old 5",
    ]);
    await revalidator.idle();
    // A failed or not-found refresh keeps the stale copy.
    expect(await titles(app, "/api/fake?ids=1,2,3,4,5")).toEqual([
      "New 1",
      "Old 2",
      "Old 3",
      "New 4",
      "Old 5",
    ]);
  });

  it("never waits on a stale refresh, and runs each one once at a time", async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    upstream.gate = gate;
    const app = appWith([cached(1, STALE), cached(2, STALE)]);
    expect(await titles(app, "/api/fake?ids=1,2")).toEqual(["Old 1", "Old 2"]);
    expect(await titles(app, "/api/fake?ids=1,2")).toEqual(["Old 1", "Old 2"]);
    expect(upstream.calls).toEqual([1, 2]);
    open();
    await revalidator.idle();
    expect(await titles(app, "/api/fake?ids=1,2")).toEqual(["New 1", "New 2"]);
  });

  it("skips ids it can't fetch when there is no row to serve", async () => {
    upstream.down = true;
    const app = appWith([cached(1, FRESH), cached(2, STALE)]);
    expect(await titles(app, "/api/fake?ids=1,2,3")).toEqual([
      "Old 1",
      "Old 2",
    ]);
  });
});

describe("GET /api/<medium>/by-id/:id", () => {
  it("serves a stale detail at once and refreshes it in the background", async () => {
    upstream.failing.add(2);
    upstream.removed.add(3);
    const app = appWith([cached(1, STALE), cached(2, STALE), cached(3, STALE)]);
    for (const id of [1, 2, 3]) {
      expect(await title(app, `/api/fake/by-id/${id}`)).toBe(`Old ${id}`);
    }
    await revalidator.idle();
    expect(await title(app, "/api/fake/by-id/1")).toBe("New 1");
    expect(await title(app, "/api/fake/by-id/2")).toBe("Old 2");
    expect(await title(app, "/api/fake/by-id/3")).toBe("Old 3");
  });

  it("waits for upstream when there is no cached detail", async () => {
    upstream.failing.add(1);
    upstream.removed.add(2);
    const app = appWith([]);
    expect((await app.request("/api/fake/by-id/1")).status).toBe(500);
    expect((await app.request("/api/fake/by-id/2")).status).toBe(404);
    expect(await title(app, "/api/fake/by-id/3")).toBe("New 3");
  });
});
