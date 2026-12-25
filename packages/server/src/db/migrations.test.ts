import BetterSqlite3 from "better-sqlite3";
import { Hono } from "hono";
import { Kysely, SqliteDialect, sql } from "kysely";
import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type * as AuthModule from "../auth/index.js";
import type * as WorkerModule from "../notifications/worker.js";
import { runMigrations } from "./migrations.js";
import type { Database } from "./types.js";

process.env.DATABASE_URL = "sqlite://:memory:";
let auth: typeof AuthModule;
let worker: typeof WorkerModule;
let database: Kysely<Database>;

beforeAll(async () => {
  auth = await import("../auth/index.js");
  worker = await import("../notifications/worker.js");
});
beforeEach(() => {
  database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
  });
});
afterEach(async () => {
  await database.destroy();
});

type Row = Record<string, unknown>;
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const insert = (table: string, row: Row) =>
  sql`INSERT INTO ${sql.table(table)} (${sql.join(
    Object.keys(row).map((column) => sql.ref(column)),
  )}) VALUES (${sql.join(Object.values(row))})`.execute(database);
const all = async (table: string) =>
  (await sql<Row>`SELECT * FROM ${sql.table(table)}`.execute(database)).rows;

/** What the tables that gain a user_id hold in a well-used release-30 database. */
const NOW = Date.parse("2026-10-17T09:00:00Z");
const SENT = sha256("movie:1:release|2026-10-17|0");
const POPULATED: Record<string, Row[]> = {
  library_items: [1, 2].map((n) => ({
    id: `movie:${n}`,
    media_type: "movie",
    source_id: String(n),
    title: `Movie ${n}`,
    status: "wishlisted",
    progress_format: "percent",
    progress_value: 12.5,
    added_at: 10,
    updated_at: 20,
    platforms: '["PC"]',
    rating: 4.5,
    excitement: 3,
    storefront: "steam",
    completions: '["2025-01-01"]',
    notes: "It's a note",
    watched_episodes: "{}",
    activity: '[{"id":"a","at":1,"changes":{}}]',
    // Gaps and order are what client checkpoints rely on.
    seq: n === 1 ? 900 : 41,
    deleted: n - 1,
  })),
  auth_sessions: [
    ["live", null],
    ["revoked", 6],
  ].map(([token, revoked_at]) => ({
    id: `session-${token}`,
    token_hash: sha256(String(token)),
    created_at: 1,
    last_seen_at: 2,
    user_agent: "Firefox",
    revoked_at,
  })),
  calendar_subscription: [{ id: "owner", token_hash: "c", created_at: 3 }],
  logbook_feed: [{ id: "owner", token_hash: "l", created_at: 4 }],
  notification_settings: [
    {
      id: "owner",
      enabled: 1,
      endpoint: "http://apprise:8000",
      destinations: "ntfy://user:p%40ss@ntfy.sh/a\ntgram://b/c",
      days_before: 0,
      updated_at: 5,
    },
  ],
  notification_deliveries: [
    {
      id: SENT,
      event_key: "movie:1:release",
      event_date: "2026-10-17",
      title: "Tsundo release reminder",
      body: "Movie 1",
      attempts: 1,
      next_attempt_at: 7,
      sent_at: 8,
      last_error: null,
    },
  ],
  import_connections: [
    {
      source: "trakt",
      enabled: 1,
      schedule: "0 3 * * *",
      account: "reader",
      base_url: "",
      api_key: "k'ey+/=%20é",
      access_token: 'tok"en',
      running: 0,
      last_slot: 123,
      last_run_at: 456,
      last_error: "Trakt said no",
      last_result: '{"added":1}',
      policy: null,
      last_preview: null,
    },
  ],
  import_settings: [{ id: "default", policy: '{"addNew":true}' }],
  import_items: [
    { source: "trakt", item_id: "movie:1", status: "finished", seen_at: 9 },
  ],
  import_book_links: [
    {
      source: "bookorbit",
      external_id: "7",
      title: "T",
      authors: "[]",
      goodreads_id: null,
      method: "ignored",
      checked_at: 10,
    },
  ],
  tv_progress: [
    { item_id: "tv:1", state_key: "behind@s1e1", evaluated_at: 11 },
  ],
};
/** Tables whose fixed row id became the user id. */
const SINGLE_ROW = [
  "calendar_subscription",
  "logbook_feed",
  "notification_settings",
  "import_settings",
];

async function populate({ account }: { account: boolean }) {
  await runMigrations(database, 30);
  if (account)
    await insert("auth_owner", {
      id: "owner",
      username: "Äda",
      password_hash: "hash",
      library_theme: "oak",
      show_progress_bars: 1,
      separate_wishlist: 1,
      created_at: 1,
      updated_at: 2,
    });
  for (const [table, rows] of Object.entries(POPULATED))
    for (const row of rows) await insert(table, row);
  await insert("movie_metadata", {
    tmdb_id: 1,
    name: "Movie 1",
    release_date: "2026-10-17",
    fetched_at: 1,
  });
}

function authApp() {
  const app = new Hono();
  auth.registerAuthRoutes(app, database);
  return app;
}

describe("migration 31: users", () => {
  it("gives every existing row to the owner, unchanged", async () => {
    await populate({ account: true });
    await runMigrations(database);

    expect(await all("users")).toEqual([
      {
        id: "owner",
        username: "Äda",
        username_key: "äda",
        password_hash: "hash",
        email: null,
        is_admin: 1,
        library_theme: "oak",
        show_progress_bars: 1,
        separate_wishlist: 1,
        created_at: 1,
        updated_at: 2,
      },
    ]);
    for (const [table, before] of Object.entries(POPULATED)) {
      const expected = before.map((row) => {
        const kept: Row = { user_id: "owner", ...row };
        // Migration 33: a feed from before profiles does not publish one.
        if (table === "logbook_feed") kept.profile_enabled = 0;
        if (SINGLE_ROW.includes(table)) delete kept.id;
        return kept;
      });
      const actual = await all(table);
      expect(actual, table).toHaveLength(expected.length);
      expect(actual, table).toEqual(expect.arrayContaining(expected));
    }
    const leftovers = await sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE name LIKE '%_v30' OR name = 'auth_owner'`.execute(database);
    expect(leftovers.rows).toEqual([]);
  });

  it("keeps live sessions signed in and revoked ones out", async () => {
    await populate({ account: true });
    await runMigrations(database);
    const status = async (token: string) =>
      (
        await authApp().request("/api/auth/status", {
          headers: { authorization: `Bearer ${token}` },
        })
      ).json();
    expect(await status("live")).toEqual({
      setupRequired: false,
      authenticated: true,
      user: { id: "owner", username: "Äda", isAdmin: true },
      registrationOpen: false,
      ssoLabel: null,
    });
    expect(await status("revoked")).toMatchObject({ authenticated: false });
  });

  it("does not send an already sent reminder again", async () => {
    await populate({ account: true });
    await runMigrations(database);
    const sent: unknown[] = [];
    await worker.runNotificationCycle(database, NOW, async (url) => {
      sent.push(url);
      return new Response("OK");
    });
    expect(sent).toEqual([]);
    // The release is due today: without its record it would have been sent.
    await database.deleteFrom("notification_deliveries").execute();
    await worker.runNotificationCycle(database, NOW, async (url) => {
      sent.push(url);
      return new Response("OK");
    });
    expect(sent).toHaveLength(1);
  });

  it("creates no user on an empty database", async () => {
    await runMigrations(database);
    for (const table of ["users", ...Object.keys(POPULATED)])
      expect(await all(table), table).toEqual([]);
  });

  it("hands a library whose account was removed to the next setup", async () => {
    await populate({ account: false });
    await runMigrations(database);
    const response = await authApp().request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "Ada", password: "password" }),
    });
    expect(await response.json()).toMatchObject({ user: { id: "owner" } });
  });

  it("requires a user for every scoped row", async () => {
    await runMigrations(database);
    for (const [table, [row]] of Object.entries(POPULATED)) {
      const unowned = { ...row };
      if (SINGLE_ROW.includes(table)) delete unowned.id;
      await expect(insert(table, unowned), table).rejects.toThrow(
        /NOT NULL constraint failed: \w+\.user_id/,
      );
    }
  });
});
