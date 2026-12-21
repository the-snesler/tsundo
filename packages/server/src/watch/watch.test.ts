import type { WatchAvailability } from "@tsundo/shared";
import BetterSqlite3 from "better-sqlite3";
import { Hono } from "hono";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../db/migrations.js";
import type { Database } from "../db/types.js";
import type { JustWatchTitle, WatchTarget } from "../justwatch/client.js";
import { JustWatchUnavailableError } from "../justwatch/client.js";
import { Revalidator } from "../metadata/revalidate.js";
import { tmdbWatchAvailability } from "../tmdb/client.js";
import {
  fetchWatchAvailability,
  WATCH_RETRY_MS,
  WATCH_TTL_MS,
  type WatchFetchResult,
  type WatchSources,
} from "./fetch.js";
import { registerWatchRoutes, serverRegion } from "./routes.js";

const target: WatchTarget = { mediaType: "movie", tmdbId: 550, region: "US" };

const justWatchTitle: JustWatchTitle = {
  id: "tm42409",
  objectType: "MOVIE",
  content: {
    fullPath: "/us/movie/fight-club",
    externalIds: { tmdbId: "550" },
  },
  offers: [
    {
      monetizationType: "FLATRATE",
      retailPriceValue: null,
      currency: null,
      standardWebURL: "https://netflix.test/fight-club",
      package: { packageId: 8, clearName: "Netflix", icon: null },
    },
  ],
};

const tmdbAvailability: WatchAvailability = {
  region: "US",
  source: "tmdb",
  link: "https://www.themoviedb.org/movie/550-fight-club/watch?locale=US",
  providers: [],
};

function sources(overrides: Partial<WatchSources> = {}) {
  return {
    justWatchById: vi.fn<WatchSources["justWatchById"]>(
      async () => justWatchTitle,
    ),
    justWatchSearch: vi.fn<WatchSources["justWatchSearch"]>(
      async () => justWatchTitle,
    ),
    tmdb: vi.fn<WatchSources["tmdb"]>(async () => ({
      name: "Fight Club",
      availability: tmdbAvailability,
    })),
    ...overrides,
  };
}

describe("fetchWatchAvailability", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reuses a known JustWatch id without searching", async () => {
    const s = sources();
    const result = await fetchWatchAvailability(
      target,
      { justWatchId: "tm42409", name: null },
      s,
    );
    expect(result).toMatchObject({
      justWatchId: "tm42409",
      ttlMs: WATCH_TTL_MS,
      availability: { source: "justwatch" },
    });
    expect(s.justWatchSearch).not.toHaveBeenCalled();
    expect(s.tmdb).not.toHaveBeenCalled();
  });

  it("searches by the cached card name when the id no longer matches", async () => {
    const s = sources({ justWatchById: vi.fn(async () => null) });
    await fetchWatchAvailability(
      target,
      { justWatchId: "tm1", name: "Fight Club" },
      s,
    );
    expect(s.justWatchSearch).toHaveBeenCalledWith("Fight Club", target);
    expect(s.tmdb).not.toHaveBeenCalled();
  });

  it("forgets an id that no longer matches when the search misses too", async () => {
    const result = await fetchWatchAvailability(
      target,
      { justWatchId: "tm1", name: "Fight Club" },
      sources({
        justWatchById: vi.fn(async () => null),
        justWatchSearch: vi.fn(async () => null),
      }),
    );
    expect(result).toEqual({
      availability: tmdbAvailability,
      justWatchId: null,
      ttlMs: WATCH_TTL_MS,
    });
  });

  it("asks TMDB for the name, once, and falls back to it on no match", async () => {
    const s = sources({ justWatchSearch: vi.fn(async () => null) });
    const result = await fetchWatchAvailability(
      target,
      { justWatchId: null, name: null },
      s,
    );
    expect(s.justWatchSearch).toHaveBeenCalledWith("Fight Club", target);
    expect(s.tmdb).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      availability: tmdbAvailability,
      justWatchId: null,
      ttlMs: WATCH_TTL_MS,
    });
  });

  it("falls back to TMDB with a short TTL when JustWatch fails", async () => {
    const s = sources({
      justWatchById: vi.fn(async () => {
        throw new JustWatchUnavailableError("HTTP 429");
      }),
    });
    const result = await fetchWatchAvailability(
      target,
      { justWatchId: "tm42409", name: "Fight Club" },
      s,
    );
    expect(result).toEqual({
      availability: tmdbAvailability,
      justWatchId: "tm42409",
      ttlMs: WATCH_RETRY_MS,
    });
  });

  it("is null when neither source has the title, and throws when TMDB fails", async () => {
    expect(
      await fetchWatchAvailability(
        target,
        { justWatchId: null, name: null },
        sources({ tmdb: vi.fn(async () => null) }),
      ),
    ).toBeNull();

    const failing = sources({
      tmdb: vi.fn(async () => {
        throw new Error("TMDB down");
      }),
    });
    await expect(
      fetchWatchAvailability(
        target,
        { justWatchId: null, name: null },
        failing,
      ),
    ).rejects.toThrow("TMDB down");
    expect(failing.justWatchSearch).not.toHaveBeenCalled();
  });
});

describe("tmdbWatchAvailability", () => {
  it("orders providers by kind, then TMDB's display priority", () => {
    const availability = tmdbWatchAvailability(
      {
        link: "https://www.themoviedb.org/movie/550-fight-club/watch?locale=US",
        buy: [
          {
            provider_id: 10,
            provider_name: "Amazon Video",
            logo_path: "/a.png",
            display_priority: 11,
          },
        ],
        rent: [
          {
            provider_id: 3,
            provider_name: "Google Play Movies",
            logo_path: null,
            display_priority: 25,
          },
          {
            provider_id: 10,
            provider_name: "Amazon Video",
            logo_path: "/a.png",
            display_priority: 11,
          },
        ],
        ads: [
          {
            provider_id: 300,
            provider_name: "Pluto TV",
            logo_path: "/p.png",
            display_priority: 77,
          },
        ],
      },
      "US",
    );
    expect(availability.source).toBe("tmdb");
    expect(
      availability.providers.map((p) => [p.name, p.offers.map((o) => o.kind)]),
    ).toEqual([
      ["Pluto TV", ["ads"]],
      ["Amazon Video", ["rent", "buy"]],
      ["Google Play Movies", ["rent"]],
    ]);
    expect(availability.providers[0]).toMatchObject({
      url: null,
      logoUrl: "https://image.tmdb.org/t/p/w154/p.png",
    });
  });

  it("is empty for a region TMDB has nothing for", () => {
    expect(tmdbWatchAvailability(undefined, "AQ")).toEqual({
      region: "AQ",
      source: "tmdb",
      link: null,
      providers: [],
    });
  });
});

describe("serverRegion", () => {
  it("uses the locale's region, else the US", () => {
    expect(serverRegion("en-GB")).toBe("GB");
    expect(serverRegion("en")).toBe("US");
    expect(serverRegion("und")).toBe("US");
  });
});

describe("GET /api/{movies,tv}/by-id/:id/watch", () => {
  let database: Kysely<Database>;
  beforeEach(async () => {
    database = new Kysely<Database>({
      dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
    });
    await runMigrations(database);
  });
  afterEach(async () => {
    await database.destroy();
  });

  const result = (region: string, name = "Netflix"): WatchFetchResult => ({
    availability: {
      region,
      source: "justwatch",
      link: null,
      providers: [{ id: 8, name, logoUrl: null, url: null, offers: [] }],
    },
    justWatchId: "tm42409",
    ttlMs: WATCH_TTL_MS,
  });

  function setup(
    fetchWatch = vi.fn<typeof fetchWatchAvailability>(async (t) =>
      result(t.region),
    ),
    revalidator = new Revalidator(),
  ) {
    const app = new Hono();
    registerWatchRoutes(app, database, fetchWatch, revalidator, "GB");
    return { app, fetchWatch, revalidator };
  }

  it("fetches once per title and region, then serves from cache", async () => {
    const { app, fetchWatch } = setup();
    const first = await app.request("/api/movies/by-id/550/watch?region=us");
    const second = await app.request("/api/movies/by-id/550/watch?region=US");
    expect(await first.json()).toEqual(result("US").availability);
    expect(await second.json()).toEqual(result("US").availability);
    expect(fetchWatch).toHaveBeenCalledTimes(1);
  });

  it("uses the server's region when the request names none", async () => {
    const { app, fetchWatch } = setup();
    const res = await app.request("/api/tv/by-id/1396/watch");
    expect(((await res.json()) as WatchAvailability).region).toBe("GB");
    expect(fetchWatch).toHaveBeenCalledWith(
      { mediaType: "tv", tmdbId: 1396, region: "GB" },
      { justWatchId: null, name: null },
    );
  });

  it("hints the card name and a JustWatch id another region found", async () => {
    await database
      .insertInto("movie_metadata")
      .values({
        tmdb_id: 550,
        name: "Fight Club",
        poster_path: null,
        genres: "[]",
        release_date: null,
        director: null,
        runtime: null,
        summary: null,
        backdrop_path: null,
        tagline: null,
        certification: null,
        vote_average: null,
        vote_count: null,
        videos: null,
        cast_members: null,
        imdb_id: null,
        fetched_at: Date.now(),
        detail_fetched_at: null,
      })
      .execute();
    const { app, fetchWatch } = setup();
    await app.request("/api/movies/by-id/550/watch?region=US");
    await app.request("/api/movies/by-id/550/watch?region=DE");
    expect(fetchWatch.mock.calls.map((call) => call[1])).toEqual([
      { justWatchId: null, name: "Fight Club" },
      { justWatchId: "tm42409", name: "Fight Club" },
    ]);
  });

  it("serves an expired row at once and refreshes it in the background", async () => {
    await database
      .insertInto("watch_availability")
      .values({
        media_type: "movie",
        tmdb_id: 550,
        region: "US",
        justwatch_id: "tm42409",
        data: JSON.stringify(result("US", "Old").availability),
        fetched_at: 0,
        expires_at: 0,
      })
      .execute();
    const { app, revalidator } = setup();
    const name = async () =>
      (
        (await (
          await app.request("/api/movies/by-id/550/watch?region=US")
        ).json()) as WatchAvailability
      ).providers[0]!.name;

    expect(await name()).toBe("Old");
    await revalidator.idle();
    expect(await name()).toBe("Netflix");
  });

  it("shares one upstream fetch between concurrent cold requests", async () => {
    const { app, fetchWatch } = setup();
    await Promise.all([
      app.request("/api/movies/by-id/550/watch?region=US"),
      app.request("/api/movies/by-id/550/watch?region=US"),
    ]);
    expect(fetchWatch).toHaveBeenCalledTimes(1);
  });

  it("rejects bad ids and regions, and 404s unknown titles", async () => {
    const { app } = setup(
      vi.fn<typeof fetchWatchAvailability>(async () => null),
    );
    expect((await app.request("/api/movies/by-id/abc/watch")).status).toBe(400);
    expect(
      (await app.request("/api/movies/by-id/550/watch?region=XX")).status,
    ).toBe(400);
    expect(
      (await app.request("/api/movies/by-id/550/watch?region=419")).status,
    ).toBe(400);
    expect((await app.request("/api/movies/by-id/550/watch")).status).toBe(404);
  });
});
