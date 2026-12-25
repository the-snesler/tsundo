import type { LibraryItem, PublicLogbookResponse } from "@tsundo/shared";
import BetterSqlite3 from "better-sqlite3";
import { Hono } from "hono";
import { Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../db/migrations.js";
import type { Database } from "../db/types.js";
import { libraryItemDocToRow } from "../sync/row.js";
import { sourceUrl } from "./feed.js";
import type * as RoutesModule from "./routes.js";

process.env.DATABASE_URL = "sqlite://:memory:";
let routes: typeof RoutesModule;
let database: Kysely<Database>;
let app: Hono;

beforeAll(async () => {
  routes = await import("./routes.js");
});
beforeEach(async () => {
  database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
  });
  await runMigrations(database);
  app = new Hono();
  routes.registerLogbookFeedRoutes(app, database);
  app.use("/api/*", async (c, next) => {
    if (c.req.header("authorization") !== "Bearer owner")
      return c.json({ error: "unauthorized" }, 401);
    c.set("user", { id: "u1", username: "one", isAdmin: true });
    await next();
  });
  routes.registerLogbookFeedSettingsRoutes(app, database);
});
afterEach(async () => {
  await database.destroy();
});

const owner = { authorization: "Bearer owner" };

function item(
  id: string,
  overrides: Partial<LibraryItem & { _deleted: boolean }> = {},
) {
  const [mediaType, sourceId] = id.split(":") as [
    LibraryItem["mediaType"],
    string,
  ];
  return libraryItemDocToRow(
    "u1",
    {
      id,
      mediaType,
      sourceId,
      title: "",
      status: "finished",
      platforms: [],
      progressFormat: "hours",
      progressValue: null,
      rating: null,
      excitement: null,
      storefront: null,
      notes: "PRIVATE NOTES",
      completions: [],
      watchedEpisodes: {},
      activity: [],
      addedAt: 1,
      updatedAt: 1,
      _deleted: false,
      ...overrides,
    },
    1,
  );
}

async function seed() {
  await database
    .insertInto("library_items")
    .values([
      item("game:1", {
        rating: 4.5,
        completions: ["2026-03-01T03:30:00.000Z"],
      }),
      item("tv:7", {
        watchedEpisodes: {
          s1e1: "2026-03-02T20:00:00.000Z",
          s1e2: "2026-03-02T21:00:00.000Z",
          s1e3: "",
        },
      }),
      item("movie:2", { completions: ["2026-02-15"] }),
      item("movie:3", { completions: ["2026-03-05"], _deleted: true }),
      item("book:4", { completions: ["2026-01-10"] }),
    ])
    .execute();
  await sql`INSERT INTO game_metadata (igdb_id, name, genres, platforms, fetched_at, cover_image_id, slug)
    VALUES (1, 'A game', '[]', '[]', 1, 'co1abc', 'a-game')`.execute(database);
  await sql`INSERT INTO tv_metadata (tmdb_id, name, fetched_at, poster_path)
    VALUES (7, 'A show', 1, '/show.jpg')`.execute(database);
  await sql`INSERT INTO movie_metadata (tmdb_id, name, fetched_at, poster_path)
    VALUES (2, 'A movie', 1, '/movie.jpg')`.execute(database);
}

async function enable(): Promise<string> {
  const response = await app.request("/api/settings/logbook-feed", {
    method: "POST",
    headers: owner,
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { path: string }).path;
}

async function read(path: string) {
  const response = await app.request(path);
  expect(response.status).toBe(200);
  return ((await response.json()) as PublicLogbookResponse).entries;
}

describe("public logbook feed settings", () => {
  it("is off by default and needs the owner session to manage", async () => {
    expect(
      (await app.request("/api/settings/logbook-feed", { method: "POST" }))
        .status,
    ).toBe(401);
    const settings = await app.request("/api/settings/logbook-feed", {
      headers: owner,
    });
    expect(await settings.json()).toEqual({ enabled: false, createdAt: null });
    expect(
      (await app.request(`/api/public/logbook/${"a".repeat(64)}`)).status,
    ).toBe(404);
  });

  it("revokes the previous URL on rotation and everything on delete", async () => {
    const first = await enable();
    expect(first).toMatch(/^\/api\/public\/logbook\/[a-f0-9]{64}$/);
    expect((await app.request(first)).status).toBe(200);

    const second = await enable();
    expect((await app.request(first)).status).toBe(404);
    expect((await app.request(second)).status).toBe(200);

    await app.request("/api/settings/logbook-feed", {
      method: "DELETE",
      headers: owner,
    });
    expect((await app.request(second)).status).toBe(404);
  });
});

describe("public logbook feed", () => {
  it("lists the logbook newest first with titles, covers and ratings only", async () => {
    await seed();
    const path = await enable();
    const response = await app.request(path);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    const body = await response.text();
    expect(body).not.toContain("PRIVATE");
    const { entries } = JSON.parse(body) as PublicLogbookResponse;

    expect(entries).toEqual([
      {
        id: "episodes:tv:7:2026-03-02",
        kind: "episodes",
        mediaType: "tv",
        title: "A show",
        date: "2026-03-02",
        at: "2026-03-02T21:00:00.000Z",
        coverUrl: "https://image.tmdb.org/t/p/w342/show.jpg",
        url: "https://www.themoviedb.org/tv/7",
        rating: null,
        episodes: "S1E1–E2",
        episodeCount: 2,
      },
      {
        id: "completion:game:1:2026-03-01",
        kind: "completion",
        mediaType: "game",
        title: "A game",
        date: "2026-03-01",
        at: "2026-03-01T03:30:00.000Z",
        coverUrl:
          "https://images.igdb.com/igdb/image/upload/t_cover_big/co1abc.jpg",
        url: "https://www.igdb.com/games/a-game",
        rating: 4.5,
      },
      {
        id: "completion:movie:2:2026-02-15",
        kind: "completion",
        mediaType: "movie",
        title: "A movie",
        date: "2026-02-15",
        at: null,
        coverUrl: "https://image.tmdb.org/t/p/w342/movie.jpg",
        url: "https://www.themoviedb.org/movie/2",
        rating: null,
      },
      {
        id: "completion:book:4:2026-01-10",
        kind: "completion",
        mediaType: "book",
        title: "Untitled book",
        date: "2026-01-10",
        at: null,
        coverUrl: null,
        // Uncached, but Goodreads pages only need the id.
        url: "https://www.goodreads.com/book/show/4",
        rating: null,
      },
    ]);
  });

  it("links a game only once its IGDB slug is cached", () => {
    expect(sourceUrl("game", "1", null)).toBeNull();
    expect(sourceUrl("game", "1", "a game/1")).toBe(
      "https://www.igdb.com/games/a%20game%2F1",
    );
  });

  it("places instants on the requested time zone's day", async () => {
    await seed();
    const path = await enable();
    const entries = await read(`${path}?tz=America/New_York&type=game`);
    expect(entries.map((e) => [e.title, e.date])).toEqual([
      ["A game", "2026-02-28"],
    ]);
  });

  it("applies limit and type filters", async () => {
    await seed();
    const path = await enable();
    expect((await read(`${path}?limit=2`)).map((e) => e.title)).toEqual([
      "A show",
      "A game",
    ]);
    expect((await read(`${path}?type=movie`)).map((e) => e.title)).toEqual([
      "A movie",
    ]);
  });

  it.each(["tz=Mars/Olympus", "limit=0", "limit=201", "limit=x", "type=song"])(
    "rejects invalid query %s",
    async (query) => {
      const path = await enable();
      expect((await app.request(`${path}?${query}`)).status).toBe(400);
    },
  );
});
