import { itemTitle, renameCompletedDates } from "@tsundo/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "./types.js";

/**
 * A single numbered, named migration. `up` runs inside a transaction; the
 * runner records `(id, name, applied_at)` in the `migrations` bookkeeping
 * table immediately after so a partially-applied migration never gets marked
 * done. Deliberately deviates from aside's create-tables-on-startup approach
 * (`ifNotExists()` everywhere, no bookkeeping) — Tsundo expects to grow new
 * media types and fields, so every schema change is a new numbered entry
 * appended to `migrations` below, never an edit to an already-shipped one.
 */
interface Migration {
  id: number;
  name: string;
  up(db: Kysely<Database>): Promise<void>;
}

const migrations: Migration[] = [
  {
    id: 1,
    name: "initial",
    async up(db) {
      await db.schema
        .createTable("library_items")
        .ifNotExists()
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("media_type", "text", (c) => c.notNull())
        .addColumn("source_id", "text", (c) => c.notNull())
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("progress", "integer")
        .addColumn("added_at", "integer", (c) => c.notNull())
        .addColumn("updated_at", "integer", (c) => c.notNull())
        .addColumn("seq", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("deleted", "integer", (c) => c.notNull().defaultTo(0))
        .execute();

      await db.schema
        .createIndex("library_items_seq")
        .ifNotExists()
        .on("library_items")
        .column("seq")
        .execute();

      await db.schema
        .createTable("game_metadata")
        .ifNotExists()
        .addColumn("igdb_id", "integer", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("cover_image_id", "text")
        .addColumn("summary", "text")
        .addColumn("genres", "text", (c) => c.notNull())
        .addColumn("platforms", "text", (c) => c.notNull())
        .addColumn("developer", "text")
        .addColumn("first_release_date", "integer")
        .addColumn("fetched_at", "integer", (c) => c.notNull())
        .execute();

      await db.schema
        .createTable("auth_owner")
        .ifNotExists()
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("password_hash", "text", (c) => c.notNull())
        .addColumn("created_at", "integer", (c) => c.notNull())
        .addColumn("updated_at", "integer", (c) => c.notNull())
        .execute();

      await db.schema
        .createTable("auth_sessions")
        .ifNotExists()
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("token_hash", "text", (c) => c.notNull().unique())
        .addColumn("created_at", "integer", (c) => c.notNull())
        .addColumn("last_seen_at", "integer", (c) => c.notNull())
        .addColumn("user_agent", "text")
        .addColumn("revoked_at", "integer")
        .execute();

      await db.schema
        .createIndex("auth_sessions_token_hash")
        .ifNotExists()
        .on("auth_sessions")
        .column("token_hash")
        .execute();
    },
  },
  {
    id: 2,
    name: "game-metadata-slug",
    async up(db) {
      await db.schema
        .alterTable("game_metadata")
        .addColumn("slug", "text")
        .execute();

      await db.schema
        .createIndex("game_metadata_slug")
        .ifNotExists()
        .unique()
        .on("game_metadata")
        .column("slug")
        .execute();
    },
  },
  {
    id: 3,
    name: "library-item-platforms",
    async up(db) {
      await db.schema
        .alterTable("library_items")
        .addColumn("platforms", "text", (c) => c.notNull().defaultTo("[]"))
        .execute();
    },
  },
  {
    id: 4,
    name: "game-metadata-platform-release-dates",
    async up(db) {
      await db.schema
        .alterTable("game_metadata")
        .addColumn("platform_release_dates", "text", (c) =>
          c.notNull().defaultTo("[]"),
        )
        .execute();
      // game_metadata is a rebuildable IGDB cache; clear it so every row
      // re-fetches with per-platform release dates on next access.
      await db.deleteFrom("game_metadata").execute();
    },
  },
  {
    id: 5,
    name: "game-metadata-detail-fields",
    async up(db) {
      await db.schema
        .alterTable("game_metadata")
        .addColumn("storyline", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("screenshots", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("videos", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("game_modes", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("themes", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("player_perspectives", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("publisher", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("aggregated_rating", "real")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("aggregated_rating_count", "integer")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("rating", "real")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("rating_count", "integer")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("stores", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("time_to_beat", "text")
        .execute();
      await db.schema
        .alterTable("game_metadata")
        .addColumn("detail_fetched_at", "integer")
        .execute();
    },
  },
  {
    id: 6,
    name: "library-item-rating-notes-completions",
    async up(db) {
      await db.schema
        .alterTable("library_items")
        .addColumn("rating", "real")
        .execute();
      await db.schema
        .alterTable("library_items")
        .addColumn("completed_dates", "text", (c) =>
          c.notNull().defaultTo("[]"),
        )
        .execute();
      await db.schema
        .alterTable("library_items")
        .addColumn("notes", "text", (c) => c.notNull().defaultTo(""))
        .execute();
    },
  },
  {
    id: 7,
    name: "library-item-progress-format",
    async up(db) {
      await db.schema
        .alterTable("library_items")
        .addColumn("progress_format", "text", (c) =>
          c.notNull().defaultTo("percent"),
        )
        .execute();
      await db.schema
        .alterTable("library_items")
        .addColumn("progress_value", "real")
        .execute();
      // Backfill: existing percent data moves into progress_value; format stays
      // "percent" (the column default). Raw SQL because `progress` is being
      // removed from the Kysely Database type.
      await sql`UPDATE library_items SET progress_value = progress`.execute(db);
      await db.schema
        .alterTable("library_items")
        .dropColumn("progress")
        .execute();
    },
  },
  {
    id: 8,
    name: "library-item-multi-media",
    async up(db) {
      await db.schema
        .alterTable("library_items")
        .addColumn("watched_episodes", "text", (c) =>
          c.notNull().defaultTo("[]"),
        )
        .execute();
      // Rename game-centric statuses to the media-neutral canonical terms.
      // Mirrors the client's RxDB migration strategy 4 exactly, so rows a
      // client already pulled converge to identical values after both
      // migrations run. Deliberately does NOT bump seq/updated_at: this is a
      // value remap, not a user write.
      await sql`UPDATE library_items SET status = CASE status
        WHEN 'playing' THEN 'active'
        WHEN 'played' THEN 'dropped'
        WHEN 'beaten' THEN 'finished'
        ELSE status END`.execute(db);
    },
  },
  {
    id: 9,
    name: "movie-tv-book-metadata-tables",
    async up(db) {
      await db.schema
        .createTable("movie_metadata")
        .addColumn("tmdb_id", "integer", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("poster_path", "text")
        .addColumn("genres", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("year", "integer")
        .addColumn("director", "text")
        .addColumn("runtime", "integer")
        .addColumn("summary", "text")
        .addColumn("backdrop_path", "text")
        .addColumn("tagline", "text")
        .addColumn("certification", "text")
        .addColumn("vote_average", "real")
        .addColumn("vote_count", "integer")
        .addColumn("videos", "text")
        .addColumn("cast_members", "text")
        .addColumn("imdb_id", "text")
        .addColumn("fetched_at", "integer", (c) => c.notNull())
        .addColumn("detail_fetched_at", "integer")
        .execute();
      await db.schema
        .createTable("tv_metadata")
        .addColumn("tmdb_id", "integer", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("poster_path", "text")
        .addColumn("genres", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("first_air_year", "integer")
        .addColumn("status", "text")
        .addColumn("number_of_seasons", "integer", (c) =>
          c.notNull().defaultTo(0),
        )
        .addColumn("number_of_episodes", "integer", (c) =>
          c.notNull().defaultTo(0),
        )
        .addColumn("networks", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("created_by", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("summary", "text")
        .addColumn("backdrop_path", "text")
        .addColumn("tagline", "text")
        .addColumn("certification", "text")
        .addColumn("vote_average", "real")
        .addColumn("vote_count", "integer")
        .addColumn("videos", "text")
        .addColumn("cast_members", "text")
        .addColumn("seasons", "text")
        .addColumn("last_air_date", "text")
        .addColumn("in_production", "integer")
        .addColumn("imdb_id", "text")
        .addColumn("fetched_at", "integer", (c) => c.notNull())
        .addColumn("detail_fetched_at", "integer")
        .execute();
      await db.schema
        .createTable("book_metadata")
        .addColumn("goodreads_id", "integer", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("cover_url", "text")
        .addColumn("authors", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("year", "integer")
        .addColumn("page_count", "integer")
        .addColumn("description", "text")
        .addColumn("publisher", "text")
        .addColumn("publication_date", "text")
        .addColumn("isbn13", "text")
        .addColumn("series_name", "text")
        .addColumn("series_position", "text")
        .addColumn("genres", "text")
        .addColumn("avg_rating", "real")
        .addColumn("ratings_count", "integer")
        .addColumn("language", "text")
        .addColumn("fetched_at", "integer", (c) => c.notNull())
        .addColumn("detail_fetched_at", "integer")
        .execute();
    },
  },
  {
    id: 10,
    name: "owner-settings",
    async up(db) {
      await db.schema
        .alterTable("auth_owner")
        .addColumn("username", "text", (c) => c.notNull().defaultTo("owner"))
        .execute();
      await db.schema
        .alterTable("auth_owner")
        .addColumn("library_theme", "text", (c) =>
          c.notNull().defaultTo("classic"),
        )
        .execute();
      await db.schema
        .alterTable("auth_owner")
        .addColumn("show_progress_bars", "integer", (c) =>
          c.notNull().defaultTo(0),
        )
        .execute();
    },
  },
  {
    id: 11,
    name: "item-activity",
    async up(db) {
      await db.schema
        .alterTable("library_items")
        .addColumn("activity", "text", (c) => c.notNull().defaultTo("[]"))
        .execute();
    },
  },
  {
    id: 12,
    name: "tv-next-episode",
    async up(db) {
      await db.schema
        .alterTable("tv_metadata")
        .addColumn("next_episode", "text")
        .execute();
      // Existing cards predate the column, so NULL there means "unknown",
      // not "nothing scheduled" — expire them so the next batch lookup
      // refetches. Detail columns stay put (detail_fetched_at untouched).
      await db.updateTable("tv_metadata").set({ fetched_at: 0 }).execute();
    },
  },
  {
    id: 13,
    name: "movie-book-release-dates",
    async up(db) {
      // Movie cards trade a bare year for TMDB's full release date. The
      // year can't be widened in place, so expire every movie card to
      // refetch it (TMDB is cheap; detail columns stay put).
      await db.schema
        .alterTable("movie_metadata")
        .addColumn("release_date", "text")
        .execute();
      await db.schema.alterTable("movie_metadata").dropColumn("year").execute();
      await db.updateTable("movie_metadata").set({ fetched_at: 0 }).execute();
      // Book cards are always fetched through the full detail query, so
      // publication_date is already populated and `year` was derived from
      // it — promoting the date to the card tier needs no refetch.
      await db.schema.alterTable("book_metadata").dropColumn("year").execute();
    },
  },
  {
    id: 14,
    name: "calendar-subscription-and-notifications",
    async up(db) {
      await db.schema
        .createTable("calendar_subscription")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("token_hash", "text", (c) => c.notNull())
        .addColumn("created_at", "integer", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("notification_settings")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("enabled", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("endpoint", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("destinations", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("days_before", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("updated_at", "integer", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("notification_deliveries")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("event_key", "text", (c) => c.notNull())
        .addColumn("event_date", "text", (c) => c.notNull())
        .addColumn("title", "text", (c) => c.notNull())
        .addColumn("body", "text", (c) => c.notNull())
        .addColumn("attempts", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("next_attempt_at", "integer", (c) => c.notNull())
        .addColumn("sent_at", "integer")
        .addColumn("last_error", "text")
        .execute();
    },
  },
  {
    id: 15,
    name: "scheduled-import-connections",
    async up(db) {
      await db.schema
        .createTable("import_connections")
        .addColumn("source", "text", (c) => c.primaryKey())
        .addColumn("enabled", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("schedule", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("account", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("base_url", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("api_key", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("access_token", "text", (c) => c.notNull().defaultTo(""))
        .addColumn("running", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("last_slot", "integer")
        .addColumn("last_run_at", "integer")
        .addColumn("last_error", "text")
        .addColumn("last_result", "text")
        .execute();
    },
  },
  {
    id: 17,
    name: "tv-first-air-date",
    async up(db) {
      // The card tier gains TMDB's full first-air date (it only kept the
      // year). Expire both tiers so every cached show refetches it; the
      // detail route also writes card columns, so a fresh detail row would
      // otherwise keep serving a null date.
      await db.schema
        .alterTable("tv_metadata")
        .addColumn("first_air_date", "text")
        .execute();
      await sql`UPDATE tv_metadata SET fetched_at = 0, detail_fetched_at = CASE WHEN detail_fetched_at IS NULL THEN NULL ELSE 0 END`.execute(
        db,
      );
    },
  },
  {
    id: 18,
    name: "bookorbit-koreader-credentials-and-book-links",
    async up(db) {
      await db.schema
        .createTable("import_book_links")
        .addColumn("source", "text", (c) => c.notNull())
        .addColumn("external_id", "text", (c) => c.notNull())
        .addColumn("title", "text", (c) => c.notNull())
        .addColumn("authors", "text", (c) => c.notNull().defaultTo("[]"))
        .addColumn("goodreads_id", "integer")
        .addColumn("method", "text", (c) => c.notNull())
        .addColumn("checked_at", "integer", (c) => c.notNull())
        .addPrimaryKeyConstraint("import_book_links_pk", [
          "source",
          "external_id",
        ])
        .execute();
      // BookOrbit switched from an expiring bearer token to its static
      // KOReader credentials. Drop the old token and pause the schedule so
      // it cannot fail every run until the owner enters the new credentials.
      await db
        .updateTable("import_connections")
        .set({
          access_token: "",
          enabled: 0,
          schedule: "",
          last_error:
            "BookOrbit now connects with KOReader sync credentials. Enter them to resume imports.",
        })
        .where("source", "=", "bookorbit")
        .execute();
    },
  },
  {
    id: 19,
    name: "item-excitement",
    async up(db) {
      // Nullable: every existing item starts with excitement unset.
      await db.schema
        .alterTable("library_items")
        .addColumn("excitement", "integer")
        .execute();
    },
  },
  {
    id: 20,
    name: "owner-separate-wishlist",
    async up(db) {
      await db.schema
        .alterTable("auth_owner")
        .addColumn("separate_wishlist", "integer", (c) =>
          c.notNull().defaultTo(0),
        )
        .execute();
    },
  },
  {
    id: 21,
    name: "tv-progress",
    async up(db) {
      await db.schema
        .alterTable("tv_metadata")
        .addColumn("last_episode", "text")
        .execute();
      await db.schema
        .alterTable("tv_metadata")
        .addColumn("aired_episodes", "integer")
        .execute();
      // NULL in the new columns means "never fetched", not "nothing aired":
      // expire cached cards so they refetch. Detail columns stay put.
      await db.updateTable("tv_metadata").set({ fetched_at: 0 }).execute();
      await db.schema
        .createTable("tv_progress")
        .addColumn("item_id", "text", (c) => c.primaryKey())
        .addColumn("state_key", "text", (c) => c.notNull())
        .addColumn("evaluated_at", "integer", (c) => c.notNull())
        .execute();
    },
  },
  {
    id: 22,
    name: "cover-hashes",
    async up(db) {
      await db.schema
        .createTable("cover_hashes")
        .addColumn("cover_key", "text", (c) => c.primaryKey())
        .addColumn("hash", "text")
        .addColumn("checked_at", "integer", (c) => c.notNull())
        .execute();
    },
  },
  {
    id: 23,
    name: "bookorbit-api-key",
    async up(db) {
      // BookOrbit moved from KOReader sync credentials to its official API.
      // The saved MD5 key cannot authenticate there: clear it and pause the
      // schedule until the owner enters an API key. Book links survive, since
      // KOReader catalog ids are BookOrbit book ids.
      await db
        .updateTable("import_connections")
        .set({
          account: "",
          api_key: "",
          access_token: "",
          enabled: 0,
          schedule: "",
          last_error:
            "BookOrbit now connects with an API key. Create one in BookOrbit and enter it to resume imports.",
        })
        .where("source", "=", "bookorbit")
        .execute();
      // Unmatched books may now match by BookOrbit's own Goodreads id, so
      // retry them on the next run instead of a week after the last search.
      await db
        .updateTable("import_book_links")
        .set({ checked_at: 0 })
        .where("source", "=", "bookorbit")
        .where("method", "=", "none")
        .execute();
    },
  },
  {
    id: 24,
    name: "person-metadata",
    async up(db) {
      await db.schema
        .createTable("person_metadata")
        .addColumn("tmdb_id", "integer", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("detail", "text", (c) => c.notNull())
        .addColumn("fetched_at", "integer", (c) => c.notNull())
        .execute();
      // Cached cast lacks TMDB person ids, which the cast rail now links
      // with: expire movie/TV detail so it refetches on next view. Card
      // columns (and their freshness) stay put.
      await db
        .updateTable("movie_metadata")
        .set({ detail_fetched_at: null })
        .execute();
      await db
        .updateTable("tv_metadata")
        .set({ detail_fetched_at: null })
        .execute();
    },
  },
  {
    id: 25,
    name: "item-storefront",
    async up(db) {
      // Nullable: every existing item starts with no storefront.
      await db.schema
        .alterTable("library_items")
        .addColumn("storefront", "text")
        .execute();
    },
  },
  {
    id: 26,
    name: "import-policies",
    async up(db) {
      // NULL policy follows the import defaults, which start as the code's
      // DEFAULT_IMPORT_POLICY (no row in import_settings). Existing
      // connections therefore switch to the new defaults.
      await db.schema
        .alterTable("import_connections")
        .addColumn("policy", "text")
        .execute();
      await db.schema
        .alterTable("import_connections")
        .addColumn("last_preview", "text")
        .execute();
      await db.schema
        .createTable("import_settings")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("policy", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("import_items")
        .addColumn("source", "text", (c) => c.notNull())
        .addColumn("item_id", "text", (c) => c.notNull())
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("seen_at", "integer", (c) => c.notNull())
        .addPrimaryKeyConstraint("import_items_pk", ["source", "item_id"])
        .execute();
    },
  },
  {
    id: 27,
    name: "library-item-completion-moments",
    async up(db) {
      // Completions (and watched episodes) may now be UTC instants as well as
      // bare days, so `completed_dates` becomes `completions`. Existing days
      // are valid moments and stay as they are. Activity entries name the
      // field too; they are rewritten with the same helper as the client's
      // RxDB migration 10, so both sides converge on identical documents.
      // Like migration 8, a value remap rather than a user write: seq and
      // updated_at stay put.
      await sql`ALTER TABLE library_items RENAME COLUMN completed_dates TO completions`.execute(
        db,
      );
      const rows = await sql<{ id: string; activity: string }>`
        SELECT id, activity FROM library_items
        WHERE activity LIKE '%"completedDates"%'`.execute(db);
      for (const row of rows.rows) {
        const { activity } = renameCompletedDates({
          activity: JSON.parse(row.activity) as unknown,
        });
        await sql`UPDATE library_items SET activity = ${JSON.stringify(activity)}
          WHERE id = ${row.id}`.execute(db);
      }
    },
  },
  {
    id: 28,
    name: "public-logbook-feed",
    async up(db) {
      // Same shape as calendar_subscription: one owner row holding the hash
      // of the feed's secret token. No row means the feed is off.
      await db.schema
        .createTable("logbook_feed")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("token_hash", "text", (c) => c.notNull())
        .addColumn("created_at", "integer", (c) => c.notNull())
        .execute();
    },
  },
  {
    id: 29,
    name: "watch-availability",
    async up(db) {
      await db.schema
        .createTable("watch_availability")
        .addColumn("media_type", "text", (c) => c.notNull())
        .addColumn("tmdb_id", "integer", (c) => c.notNull())
        .addColumn("region", "text", (c) => c.notNull())
        .addColumn("justwatch_id", "text")
        .addColumn("data", "text", (c) => c.notNull())
        .addColumn("fetched_at", "integer", (c) => c.notNull())
        .addColumn("expires_at", "integer", (c) => c.notNull())
        .addPrimaryKeyConstraint("watch_availability_pk", [
          "media_type",
          "tmdb_id",
          "region",
        ])
        .execute();
    },
  },
  {
    id: 30,
    name: "library-item-titles",
    async up(db) {
      // Items carry a title snapshot (shared `LibraryItem.title`), so a
      // freshly synced or imported item never shows as a bare id while its
      // card is still loading. Backfilled from the metadata caches; an item
      // with no cached card keeps "" until the release worker's title pass
      // fetches one.
      await db.schema
        .alterTable("library_items")
        .addColumn("title", "text", (c) => c.notNull().defaultTo(""))
        .execute();
      // Unlike migrations 8 and 27, the client cannot derive this value (its
      // RxDB migration 11 starts every item at ""), so backfilled rows take
      // new seqs, in their existing order, and every device pulls them once.
      // updated_at stays put: a title is not a user edit.
      const rows = await sql<{ id: string; name: string }>`
        SELECT li.id AS id, COALESCE(g.name, m.name, t.name, b.name) AS name
        FROM library_items li
        LEFT JOIN game_metadata g ON li.media_type = 'game'
          AND g.igdb_id = CAST(li.source_id AS INTEGER)
        LEFT JOIN movie_metadata m ON li.media_type = 'movie'
          AND m.tmdb_id = CAST(li.source_id AS INTEGER)
        LEFT JOIN tv_metadata t ON li.media_type = 'tv'
          AND t.tmdb_id = CAST(li.source_id AS INTEGER)
        LEFT JOIN book_metadata b ON li.media_type = 'book'
          AND b.goodreads_id = CAST(li.source_id AS INTEGER)
        WHERE li.deleted = 0
        ORDER BY li.seq, li.id`.execute(db);
      const max = await sql<{ seq: number | null }>`
        SELECT MAX(seq) AS seq FROM library_items`.execute(db);
      let seq = Number(max.rows[0]?.seq ?? 0);
      for (const row of rows.rows) {
        const title = itemTitle(row.name);
        if (!title) continue;
        seq += 1;
        await sql`UPDATE library_items SET title = ${title}, seq = ${seq}
          WHERE id = ${row.id}`.execute(db);
      }
    },
  },
];

/**
 * Ensures the `migrations` bookkeeping table exists, then applies every
 * migration whose id has not yet been recorded, in ascending id order, each
 * inside its own transaction. `throughId` stops early (tests use it to build
 * a database as an older release left it).
 */
export async function runMigrations(
  db: Kysely<Database>,
  throughId = Infinity,
): Promise<void> {
  await db.schema
    .createTable("migrations")
    .ifNotExists()
    .addColumn("id", "integer", (c) => c.primaryKey())
    .addColumn("name", "text", (c) => c.notNull())
    .addColumn("applied_at", "integer", (c) => c.notNull())
    .execute();

  const applied = await db.selectFrom("migrations").select("id").execute();
  const appliedIds = new Set(applied.map((row) => row.id));

  const pending = migrations
    .filter(
      (migration) => !appliedIds.has(migration.id) && migration.id <= throughId,
    )
    .sort((a, b) => a.id - b.id);

  for (const migration of pending) {
    await db.transaction().execute(async (trx) => {
      await migration.up(trx);
      await trx
        .insertInto("migrations")
        .values({
          id: migration.id,
          name: migration.name,
          applied_at: Date.now(),
        })
        .execute();
    });
  }
}
