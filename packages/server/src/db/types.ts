/**
 * Kysely table interfaces. Column names are snake_case to keep the SQL in the
 * common SQLite/Postgres subset; the sync layer maps to/from the camelCase
 * LibraryItem contract in sync/row.ts.
 */

/**
 * Synced library item — contract fields + server-owned replication cursor.
 * Primary key (user_id, id): the wire id repeats across users.
 */
export interface LibraryItemsTable {
  /** users.id */
  user_id: string;
  id: string;
  media_type: string;
  source_id: string;
  /** Title snapshot (shared `LibraryItem.title`); "" while unknown. */
  title: string;
  status: string;
  /** Log format for progress_value; one of the media type's LOG_FORMATS. */
  progress_format: string;
  /** Progress amount in progress_format's unit; NULL until logged. */
  progress_value: number | null;
  added_at: number;
  updated_at: number;
  /** JSON-encoded string[] — IGDB platform names the user owns this on. */
  platforms: string;
  /** Half-star rating 0.5–5; NULL when unrated. */
  rating: number | null;
  /** Integer excitement level 1–4; NULL when unset. */
  excitement: number | null;
  /** Games only: PC storefront id (see STOREFRONTS); NULL when unset. */
  storefront: string | null;
  /** JSON-encoded Moment[] (see shared moments.ts): UTC instants
   *  ("2026-11-22T05:46:40.000Z") or, when only the day is known, bare
   *  "YYYY-MM-DD" days. */
  completions: string;
  /** Free-text notes; empty string when none. */
  notes: string;
  /** JSON-encoded Record<episodeKey, Moment | ""> (e.g.
   *  {"s1e3":"2024-06-01T21:40:00.000Z"}); "{}" for non-TV items. */
  watched_episodes: string;
  /** JSON-encoded ItemActivity[]. */
  activity: string;
  /** server-owned replication cursor */
  seq: number;
  /** 0 | 1 — SQLite has no native boolean */
  deleted: number;
}

/**
 * Server-only IGDB metadata cache. Never part of the RxDB sync protocol —
 * populated lazily by the games API from IGDB responses.
 */
export interface GameMetadataTable {
  igdb_id: number;
  /** IGDB's unique URL slug; null for rows cached before migration 002. */
  slug: string | null;
  name: string;
  cover_image_id: string | null;
  summary: string | null;
  /** JSON-encoded string[] */
  genres: string;
  /** JSON-encoded string[] */
  platforms: string;
  /** JSON-encoded PlatformRelease[] — earliest release date per platform. */
  platform_release_dates: string;
  developer: string | null;
  /** epoch seconds */
  first_release_date: number | null;
  /** epoch ms — when this row was last (re)fetched from IGDB */
  fetched_at: number;
  storyline: string | null;
  /** JSON-encoded string[] */
  screenshots: string | null;
  /** JSON-encoded GameVideo[] */
  videos: string | null;
  /** JSON-encoded string[] */
  game_modes: string | null;
  /** JSON-encoded string[] */
  themes: string | null;
  /** JSON-encoded string[] */
  player_perspectives: string | null;
  publisher: string | null;
  aggregated_rating: number | null;
  aggregated_rating_count: number | null;
  rating: number | null;
  rating_count: number | null;
  /** JSON-encoded StoreLink[] */
  stores: string | null;
  /** JSON-encoded TimeToBeat */
  time_to_beat: string | null;
  /** epoch ms — NULL means the detail tier has never been fetched */
  detail_fetched_at: number | null;
}

/**
 * Server-only TMDB movie metadata cache. Never synced — populated lazily by
 * the movies API. Card columns are always set; detail columns stay NULL
 * until the first detail fetch (`detail_fetched_at`).
 */
export interface MovieMetadataTable {
  tmdb_id: number;
  name: string;
  /** bare TMDB image path, e.g. "/gDzOcq0.jpg" */
  poster_path: string | null;
  /** JSON-encoded string[] */
  genres: string;
  /** ISO YYYY-MM-DD */
  release_date: string | null;
  director: string | null;
  /** minutes */
  runtime: number | null;
  summary: string | null;
  backdrop_path: string | null;
  tagline: string | null;
  certification: string | null;
  vote_average: number | null;
  vote_count: number | null;
  /** JSON-encoded MediaVideo[] */
  videos: string | null;
  /** JSON-encoded CastMember[] ("cast" is a SQL keyword) */
  cast_members: string | null;
  imdb_id: string | null;
  /** epoch ms — when the card tier was last (re)fetched from TMDB */
  fetched_at: number;
  /** epoch ms — NULL means the detail tier has never been fetched */
  detail_fetched_at: number | null;
}

/** Server-only TMDB TV metadata cache; same card/detail split as movies. */
export interface TvMetadataTable {
  tmdb_id: number;
  name: string;
  poster_path: string | null;
  /** JSON-encoded string[] */
  genres: string;
  first_air_year: number | null;
  /** ISO YYYY-MM-DD of the first aired episode; card tier */
  first_air_date: string | null;
  /** TMDB series status, e.g. "Returning Series" | "Ended" */
  status: string | null;
  /** excludes season 0 (Specials) */
  number_of_seasons: number;
  /** excludes specials; denominator for derived watch progress */
  number_of_episodes: number;
  /** JSON-encoded string[] */
  networks: string;
  /** JSON-encoded string[] */
  created_by: string;
  summary: string | null;
  /** JSON-encoded TvAiring | null (TMDB next_episode_to_air); card tier */
  next_episode: string | null;
  /** JSON-encoded TvLastAiring | null (TMDB last_episode_to_air); card tier */
  last_episode: string | null;
  /** Regular episodes aired through last_episode; card tier */
  aired_episodes: number | null;
  backdrop_path: string | null;
  tagline: string | null;
  /** US content rating, e.g. "TV-MA" */
  certification: string | null;
  vote_average: number | null;
  vote_count: number | null;
  /** JSON-encoded MediaVideo[] */
  videos: string | null;
  /** JSON-encoded CastMember[] */
  cast_members: string | null;
  /** JSON-encoded TvSeason[] incl. episodes; the episode catalog */
  seasons: string | null;
  /** ISO YYYY-MM-DD */
  last_air_date: string | null;
  /** 0 | 1 — SQLite has no native boolean */
  in_production: number | null;
  imdb_id: string | null;
  fetched_at: number;
  detail_fetched_at: number | null;
}

/** Server-only Goodreads book metadata cache; same card/detail split. */
export interface BookMetadataTable {
  /** Goodreads legacy numeric book id (from /book/show/{id}-{slug}). */
  goodreads_id: number;
  name: string;
  /** full gr-assets CDN URL; loaded directly by the client */
  cover_url: string | null;
  /** JSON-encoded string[] */
  authors: string;
  /** ISO YYYY-MM-DD */
  publication_date: string | null;
  page_count: number | null;
  description: string | null;
  publisher: string | null;
  isbn13: string | null;
  series_name: string | null;
  /** Goodreads series position; may be fractional like "1.5" */
  series_position: string | null;
  /** JSON-encoded string[] */
  genres: string | null;
  /** Goodreads community average, 0–5 */
  avg_rating: number | null;
  ratings_count: number | null;
  language: string | null;
  fetched_at: number;
  detail_fetched_at: number | null;
}

/** Accounts. `id` is opaque and permanent; every user-owned row refers to it. */
export interface UsersTable {
  id: string;
  username: string;
  /** Lowercased username; unique, and what sign-in looks up. */
  username_key: string;
  /** NULL when the account has no password. */
  password_hash: string | null;
  /** As single sign-on last reported it; not unique, and matches nothing. */
  email: string | null;
  /** 0 | 1 — recorded and reported, but gates nothing yet */
  is_admin: number;
  library_theme: string;
  /** 0 | 1 — SQLite has no native boolean */
  show_progress_bars: number;
  /** 0 | 1 */
  separate_wishlist: number;
  created_at: number;
  updated_at: number;
}

/**
 * Server-side sessions. The browser only sees the random token; SQLite stores
 * the sha256 hash so a database dump does not contain live bearer tokens.
 */
export interface AuthSessionsTable {
  id: string;
  user_id: string;
  token_hash: string;
  created_at: number;
  last_seen_at: number;
  user_agent: string | null;
  revoked_at: number | null;
}

/** Ids of deleted accounts. Triggers refuse new rows for them in every table
 *  with a user_id, so work still in flight cannot leave any behind. */
export interface DeletedUsersTable {
  id: string;
  deleted_at: number;
}

/**
 * Who a user is at the single sign-on provider: at most one identity per
 * issuer, and one user per identity.
 */
export interface UserIdentitiesTable {
  /** The id token's `iss`, exactly as issued. */
  issuer: string;
  /** Its `sub`. */
  subject: string;
  user_id: string;
  created_at: number;
}

/** Versioned migration bookkeeping — one row per applied migration. */
export interface MigrationsTable {
  id: number;
  name: string;
  applied_at: number;
}

/** One row per user; no row means the feed is off. */
export interface CalendarSubscriptionTable {
  user_id: string;
  token_hash: string;
  created_at: number;
}

/** A user's public logbook feed token hash; no row means the feed is off, and
 *  the profile page with it. */
export interface LogbookFeedTable {
  user_id: string;
  token_hash: string;
  created_at: number;
  profile_enabled: number;
}

/** Server-only integration secrets; never part of library replication. */
export interface NotificationSettingsTable {
  user_id: string;
  enabled: number;
  endpoint: string;
  destinations: string;
  days_before: number;
  updated_at: number;
}

/** Primary key (user_id, id): two users may be reminded of one release. */
export interface NotificationDeliveriesTable {
  user_id: string;
  id: string;
  event_key: string;
  event_date: string;
  title: string;
  body: string;
  attempts: number;
  next_attempt_at: number;
  sent_at: number | null;
  last_error: string | null;
}

export interface Database {
  import_connections: ImportConnectionsTable;
  import_book_links: ImportBookLinksTable;
  import_settings: ImportSettingsTable;
  import_items: ImportItemsTable;
  library_items: LibraryItemsTable;
  game_metadata: GameMetadataTable;
  movie_metadata: MovieMetadataTable;
  tv_metadata: TvMetadataTable;
  book_metadata: BookMetadataTable;
  users: UsersTable;
  auth_sessions: AuthSessionsTable;
  deleted_users: DeletedUsersTable;
  user_identities: UserIdentitiesTable;
  migrations: MigrationsTable;
  calendar_subscription: CalendarSubscriptionTable;
  logbook_feed: LogbookFeedTable;
  notification_settings: NotificationSettingsTable;
  notification_deliveries: NotificationDeliveriesTable;
  tv_progress: TvProgressTable;
  cover_hashes: CoverHashesTable;
  person_metadata: PersonMetadataTable;
  watch_availability: WatchAvailabilityTable;
}

/**
 * Cache of "where to watch" per title and region
 * (`GET /api/{movies,tv}/by-id/:id/watch`), from JustWatch or, failing
 * that, TMDB. Stored whole as JSON like `person_metadata`.
 */
export interface WatchAvailabilityTable {
  media_type: "movie" | "tv";
  tmdb_id: number;
  /** ISO 3166-1 alpha-2, e.g. "US". */
  region: string;
  /** JustWatch node id (e.g. "tm42409"), the same in every region, so a
   *  new region or a refresh skips the title search. Null until matched. */
  justwatch_id: string | null;
  /** JSON-encoded `WatchAvailability`. */
  data: string;
  /** epoch ms */
  fetched_at: number;
  /** epoch ms; sooner than the usual TTL when JustWatch failed and the
   *  row holds the TMDB fallback. */
  expires_at: number;
}

/**
 * Cache of TMDB person pages (`GET /api/people/by-id/:id`). The whole
 * `PersonDetail` DTO is stored as JSON: nothing queries its fields, and the
 * credit list is only ever read back whole.
 */
export interface PersonMetadataTable {
  tmdb_id: number;
  name: string;
  /** JSON-encoded `PersonDetail`. */
  detail: string;
  /** epoch ms */
  fetched_at: number;
}

/**
 * Server-only ThumbHash cache for cover art, shared by every medium and keyed
 * by `covers/coverKeys.ts` keys (e.g. "igdb:co4hni", "tmdb:/abc.jpg"), so
 * refetching a card never discards its hash.
 */
export interface CoverHashesTable {
  cover_key: string;
  /** Base64 ThumbHash; NULL when the last attempt failed. */
  hash: string | null;
  /** epoch ms of the last attempt; failures retry a day later. */
  checked_at: number;
}

/**
 * Server-only memory of the TV progress pass (`tv/progress.ts`): the watch
 * state it last saw per library item, so it changes a status only when the
 * show's state changes, never repeatedly undoing a manual choice.
 */
export interface TvProgressTable {
  user_id: string;
  /** library_items.id, e.g. "tv:1396" */
  item_id: string;
  /** `${TvWatchState}@${episodeKey}` of the latest aired episode */
  state_key: string;
  evaluated_at: number;
}

export interface ImportConnectionsTable {
  user_id: string;
  source: string;
  enabled: number;
  schedule: string;
  account: string;
  base_url: string;
  api_key: string;
  access_token: string;
  running: number;
  last_slot: number | null;
  last_run_at: number | null;
  last_error: string | null;
  last_result: string | null;
  /** JSON ImportPolicy; NULL follows the import defaults. */
  policy: string | null;
  /** JSON ImportPreview from the last preview, cleared when settings change. */
  last_preview: string | null;
}

/** Server-only import settings: each user's default policy. */
export interface ImportSettingsTable {
  user_id: string;
  /** JSON ImportPolicy */
  policy: string;
}

/**
 * Server-only memory of what each source last reported per library item, so
 * an import changes a status only when the source's status changes (like
 * `tv_progress`), never repeatedly undoing a manual choice.
 */
export interface ImportItemsTable {
  user_id: string;
  source: string;
  /** library_items.id, e.g. "game:1942" */
  item_id: string;
  /** The ItemStatus the source last reported. */
  status: string;
  seen_at: number;
}

/** Server-only source book → Goodreads ID matches, cached across import runs. */
export interface ImportBookLinksTable {
  user_id: string;
  source: string;
  external_id: string;
  title: string;
  /** JSON-encoded string[] */
  authors: string;
  /** Goodreads legacy book id; NULL when unmatched or ignored. */
  goodreads_id: number | null;
  /** BookLinkMethod */
  method: string;
  checked_at: number;
}
