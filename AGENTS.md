# Repository Guidelines

## Project Overview

Tsundo is a media tracker focused on the _physicality_ of a collection —
what you own, what you're playing/watching/reading, what you've finished —
rather than a generic watchlist. It tracks **games (IGDB), movies + TV
shows (TMDB), and books (Goodreads via its internal endpoints,
Grimmory-style)**. Local-first: the client writes to an in-browser RxDB
database that syncs to a thin server, which persists to SQLite, so the
library works offline and stays consistent across devices. Single-container,
self-hostable, for one person or a group of friends: every user has a library
of their own.

## Architecture & Data Flow

pnpm workspaces + Turbo, three packages, mirroring the shared-contract /
generic-sync pattern used by the sibling project `aside`:

```
packages/
├── shared/  @tsundo/shared   the client↔server contract (tsup: esm+cjs+dts)
│   └── src/
│       ├── types.ts        LibraryItem / Checkpoint / ItemStatus / MediaType / LOG_FORMATS / episodeKey()
│       ├── schema.ts       RxDB JSON schema (libraryItemSchema, v8) + migration strategies — the *only* synced schema
│       ├── validation.ts   zod libraryItemDocSchema — server push-boundary guard
│       ├── conflict.ts     createLwwConflictHandler<TDoc>() + libraryItemConflictHandler
│       ├── metadata.ts     game DTOs: SearchResult / GameMetadata (card) / GameDetail (detail) + GameVideo/StoreLink/TimeToBeat — HTTP-only, never synced
│       ├── movies.ts / tv.ts / books.ts   the same card/detail DTO split per medium (Movie*/Tv*/Book*), incl. TvSeason/TvEpisode (the episode catalog) — HTTP-only, never synced
│       ├── people.ts       PersonDetail/PersonCredit for the actor page (CastMember.id links to it) — HTTP-only, never synced
│       ├── watch.ts        WatchAvailability/WatchProvider/WatchOffer for "where to watch" + parseRegion()/localeRegion() — HTTP-only, never synced
│       ├── contract.test.ts    asserts zod ↔ RxDB schema field alignment stays in lockstep
│       └── index.ts        barrel export
├── client/  @tsundo/client  Vite + React 18 + RxDB (Dexie storage) + Tailwind v4
│   └── src/
│       ├── db/
│       │   ├── database.ts     getDatabase(scope): one per user ('tsundodb' for the first account `owner`, else 'tsundodb-<user id>'; replicated) or 'tsundodb-guest' (logged-out visitors, never replicated); collections: library_items (synced) + game_metadata/movie_metadata/tv_metadata/book_metadata (local-only card caches)
│       │   ├── collections.ts  library_items (schema+migrationStrategies+conflictHandler) + the four card caches (schema only — never replicated, so no conflictHandler)
│       │   ├── gameCards.ts / movieCards.ts / tvCards.ts / bookCards.ts   per-medium card-cache docs + upsert helpers
│       │   └── replication.ts  startReplication(db, session) → /api/sync/<name>/{pull,push,stream}, bound to that session and refusing any other user's database; only library_items — card caches are deliberately never passed in
│       ├── features/
│       │   ├── library/Library.tsx   grid of owned items across all media, reads card metadata reactively from the four local caches (renders offline), refreshed over HTTP on mount
│       │   ├── search/Search.tsx     tabbed search (Games/Movies/TV/Books) against the per-medium /api/*/search endpoints
│       │   ├── detail/GameDetail.tsx | MovieDetail.tsx | TvDetail.tsx | BookDetail.tsx   per-medium detail screens on the shared DetailScreen frame (loading/not-found/hero/activity); each warms its card cache on load. TvDetail owns episode tracking (TvEpisodes rail/list, episodeProgress.ts aired/next-up rules). Movie/TV pages add WatchRail (where to watch, fetched separately in the browser's region, watchRegion.ts).
│       │   ├── demo/           guest-only demo shelf: DEMO_ITEMS plan + bundled demoCards.json fixture (scripts/demo-fixture.mjs), GuestEmptyShelf/GuestShelfNotice
│       │   ├── lists/          automatic lists (/lists index + /lists/:id shelf/list view): predicate-defined, never stored or synced
│       │   ├── tsundone/       the year in review ("Tsundone 2026"): full-screen /tsundone/:year story, Home parcel, share card
│       │   ├── media/          the shared item-editing layer: per-media status labels/subsets (status.ts), LogTarget + newLibraryItem (libraryActions.ts), StatusControl/LogPopover/LogModal/useLogPopover, MediaCover
│       │   ├── profile/        /u/:username, a user's public logbook (works signed out); rows shared with the Logbook through logbook/EntryRow.tsx. Build links with `profileHref()`: old usernames can hold any character
│       │   └── games/          game-only visuals: GameCover physical-case rendering + platform templates; `selectGameCase()` picks the template key (PC/DOS pick a big box, jewel case, DVD case or modern strip by PC release year)
│       ├── routes.ts       react-router v7 (framework mode) route config: / , /search, /games/:slug, /movies/:id, /tv/:id, /books/:id, /people/:id, /logbook, /tsundone/:year?, /u/:username, /calendar, /lists, /lists/:listId, /recommendations, /settings, catch-all
│       ├── images.ts       gameImageUrl() (IGDB proxy) + tmdbImageUrl() (direct TMDB CDN); book covers are full URLs loaded directly; coverPlaceholderStyle() decodes card ThumbHashes
│       ├── session.ts      the signed-in session {token, userId}: one stored value, one in-memory copy per tab
│       ├── userScope.ts    names of per-user browser storage: databaseName(scope), scopedKey(scope, name)
│       ├── auth.ts         login/signup/setup/credential requests, authFetch() wrapper
│       ├── authSession.ts  status checks across retries, tabs and offline starts (which user is shown)
│       ├── App.tsx, main.tsx, AuthScreen.tsx, index.css (Tailwind v4 theme tokens)
└── server/  @tsundo/server  Hono on @hono/node-server
    └── src/
        ├── index.ts   loads .env, initDb(), createApp(), serve()
        ├── app.ts     route wiring: cors → /health → auth routes → images → auth gate → sync routes (library_items only) → games/movies/tv/books/people/watch routes → static (prod)
        ├── sync/
        │   ├── collection.ts   SyncCollection<TDoc> + equalDocs() conflict check — the generic pull/push/stream seam
        │   ├── library-items.ts  the one synced collection today (name 'library_items')
        │   ├── row.ts   camelCase ↔ snake_case doc/row mapping for library_items
        │   ├── pull.ts / push.ts / stream.ts   generic checkpointed pull, conflict-checked push, EventEmitter-backed SSE
        ├── db/
        │   ├── index.ts       Kysely singleton; dialect switch (SQLite live, Postgres throws "not implemented")
        │   ├── migrations.ts  numbered Migration[] with a `migrations` bookkeeping table (append-only, never edit shipped ones)
        │   ├── sequence.ts    in-memory per-table monotonic seq counters, primed from MAX(seq) on boot
        │   └── types.ts       Kysely Database interface (snake_case tables); per-medium *MetadataTable carries both card and detail columns, detail columns NULL until first detail fetch
        ├── cli.ts     second entry point (dist/cli.js): list-users, reset-password, delete-user
        ├── auth/   scrypt passwords + sha256-hashed bearer session tokens (index.ts); currentUserId(c) (context.ts); accounts.ts + cli.ts behind the command line, which must not import `db/index.ts` (it creates or renames databases); ssoRoutes.ts + oidc.ts + identities.ts for single sign-on
        ├── igdb/           IGDB v4 API client (Twitch OAuth2, self-throttle, 401-retry-once); CARD_FIELDS/DETAIL_FIELDS query splitting, best-effort time-to-beat
        ├── tmdb/           TMDB v3 client (static Bearer TMDB_TOKEN, ~100ms self-throttle, 429-retry-once); movie/tv search + card/detail fetches, per-season episode fetches
        ├── goodreads/      Goodreads client (autocomplete search JSON; book data parsed from the public book page's `__NEXT_DATA__` Apollo cache, falling back to internal AppSync GraphQL getBookPageData with a browser User-Agent; 10-min cool-down per route after an AWS WAF challenge; ~1s+jitter throttle; GOODREADS_APPSYNC_KEY / GOODREADS_USER_AGENT env overrides)
        ├── covers/         ThumbHash cover placeholders: size-independent cover keys + background hashing queue → cover_hashes
        ├── games/ movies/ tv/ books/   cache-first metadata endpoints per medium — search / batch-by-ids card / detail (by-slug for games, by-id elsewhere); row↔DTO mappers and upserts live directly in each routes.ts
        ├── people/         GET /api/people/by-id/:id — TMDB person + acting credits, cached whole as JSON in person_metadata (shared TTL; no card tier or search)
        ├── justwatch/      JustWatch's unofficial GraphQL client (non-commercial use only): title search matched by TMDB id, offers per country, 1s throttle, 10-min cool-down on HTTP/network failure
        └── watch/          GET /api/{movies,tv}/by-id/:id/watch?region= — JustWatch offers, falling back to TMDB watch/providers; cached per title+region in watch_availability (1-day TTL, stale-while-revalidate)
```

**`shared` is load-bearing.** `LibraryItem`'s shape, its RxDB schema, its zod
validator, and its conflict handler all live in `packages/shared/src` and are
imported by both client and server. If they drift, sync corrupts silently —
`contract.test.ts` is the guardrail that keeps zod and the RxDB schema
aligned.

### Sync protocol

Standard RxDB replication, one collection today:

- `library_items` (read-write, id `${mediaType}:${sourceId}`, e.g. `game:1942`,
  `movie:438631`, `tv:1396`, `book:54493401`) — goes through the full
  pull/push/stream trio below. Metadata (card and detail tiers, all media) is
  deliberately **not** part of this protocol — see below.

- **pull** — client POSTs `{checkpoint, batchSize}`; server returns rows
  since `checkpoint.seq` and a new checkpoint from the last row's `seq`
  (`sync/pull.ts`). The server owns the monotonic `seq` cursor
  (`db/sequence.ts`), not client clocks.
- **push** — client POSTs `PushRow<TDoc>[]` (`{newDocumentState,
assumedMasterState}`); server validates with zod (`coll.parse`), diffs the
  real master against `assumedMasterState` via `equalDocs()`, and either
  upserts (assigning the next `seq`) or returns the real master as a
  conflict for the client to reconcile (`sync/push.ts`).
- **stream** — SSE (`hono/streaming` `streamSSE`) fed by an in-process
  `EventEmitter`, namespaced by collection and user (`sync/stream.ts`); every
  writer calls `emitChanges()`, which splits a batch into one event per user,
  so a user's other tabs/devices update live and nobody else's do.
  Single-container/single-process — no external broker.
- **Users** — the wire protocol knows nothing of users: ids stay
  `${mediaType}:${sourceId}` and the session decides whose copy is meant.
  `library_items` is keyed `(user_id, id)`. `seq` is one counter, and the
  write lock one queue, across all users, so a user's own seqs have gaps.
  Because ids repeat across users, every sync request also carries `?user=`,
  the user whose browser database is being synced; the server answers 400
  without it and 409 when the session is somebody else's.
- **Revocation** — an open stream checks its session in the database before
  each event and ping, so one revoked by another request, or by the CLI in
  another process, gets nothing more and is closed.
- **Conflict resolution** — deterministic LWW (`shared/src/conflict.ts`):
  newer `updatedAt` wins → tie prefers the deleted doc → stable
  JSON-key-sorted comparison as a final tiebreak. Deletes are soft
  (`_deleted: true`) and still bump `updatedAt` so LWW sees them as a later
  write.

### Users

`users.id` is opaque and permanent (`owner` for an account that predates
migration 31, random otherwise); usernames change and are unique by
`username_key`. The first account is made by `/api/auth/setup` and is an admin;
others sign up at `/api/auth/signup` while `REGISTRATION=open` (default
`closed`; status reports `registrationOpen`). `shared/src/accounts.ts` has the
rules for new usernames and passwords, never applied to a login.
`is_admin` is reported but gates nothing. The auth middleware sets `user` on the
Hono context, and handlers read it with `currentUserId(c)`, which answers 401
when a route was mounted outside the gate. Everything a user owns has a
`user_id` in its primary key, with no default, and helpers take `userId` as a
required argument. Feed tokens resolve to their user first and read only that
user. Catalog caches are shared, and workers look each title up once however
many users own it. `server/src/isolation.test.ts` drives the real app as two
users holding the same item ids; its route list fails until a new route is
placed there, so add the matching isolation check with it.

`deleteAccount` clears every table that has a `user_id` column, read from the
schema. It also records the id in `deleted_users`, and a trigger on each of
those tables refuses inserts for such an id, so an import in flight cannot write
a deleted user's rows back. A migration that adds or rebuilds a table with a
`user_id` must call `refuseDeletedUsers`; `auth/cli.test.ts` fails otherwise.

**Single sign-on** (`auth/ssoRoutes.ts`, whose comment lists the steps; one
OpenID Connect provider through `openid-client`, all of it in `auth/oidc.ts`). A
flow is bound twice: the cookie set by `/authorize` ties the callback to the
browser, and the `verifier` in the tab's sessionStorage (`client/src/ssoReturn.ts`)
ties the one-time code in the URL fragment to the tab. Nothing is signed in or
linked before `/exchange` has both, and a link also needs the session of the user
who started it. Pending state is in memory. `user_identities` is keyed by
`(issuer, subject)`; `users.email` is display only and must never match accounts.
`password_hash` is NULL for accounts that only use single sign-on.
Log provider errors only through `report`: the library's errors carry codes and
tokens. `auth/fakeOidcProvider.ts` is the provider for tests.

**In the browser.** Never let one user's data reach another's account:

- A tab acts on its own copy of the session, not on whatever localStorage says.
  Only `App` changes it: on a sign-in here, or by adopting another tab's change,
  which remounts everything under a new user id. `authFetch` uses that copy;
  work that may outlast the session (replication) passes its session explicitly.
- Anything kept in the browser is filed under the `scope` from
  `AppOutletContext` (a user id or `guest`): the database, and localStorage
  through `scopedKey`.
- A session without a user id is from before ids were remembered. `App` shows
  the server's answer, or offline the first account's library, and syncs
  nothing until the server has named the user. `legacyStorage.ts` migrates the
  old keys.

### Metadata: card/detail tiers and the offline card caches

Catalog metadata is HTTP-only — it never goes through RxDB replication
(the one exception is each item's `title` snapshot; see Domain model),
because it's a deterministic, server-owned cache of upstream data (IGDB,
TMDB, Goodreads) the client never writes to (nothing to conflict-resolve).
Two tiers per medium, DTOs in `shared/src/{metadata,movies,tv,books}.ts`,
each backed by its own server-side SQLite table (`game_metadata`,
`movie_metadata`, `tv_metadata`, `book_metadata`):

- **Card** (`GameMetadata`/`MovieMetadata`/`TvMetadata`/`BookMetadata`) — the
  small fields the library grid needs. Served batched via
  `GET /api/<medium>?ids=`; search via `GET /api/<medium>/search?q=`.
- **Detail** (`*Detail extends *Metadata`) — the heavy fields the detail page
  needs (screenshots/videos/cast/seasons+episodes/description…). Served on
  demand via `GET /api/games/by-slug/:slug` (games keep IGDB slugs) or
  `GET /api/{movies,tv,books}/by-id/:id` (TMDB has no slugs; Goodreads uses
  its legacy numeric book id).

Server-side, each `<medium>/routes.ts` treats a cached row as stale after
`METADATA_TTL_MS` (7 days), or sooner around a release: a collection's
`releaseDays` hook names the ISO days its card hinges on, and
`metadata/freshness.ts` refreshes a row daily in the 30 days before one
and once after it passes. Card and detail freshness are tracked
independently (`fetched_at` vs. `detail_fetched_at`), so a card-only row
backfills its detail columns in place on first detail view. Routes are
stale-while-revalidate: a stale card, detail or person is served at once and
refetched in the background (`metadata/revalidate.ts`, one refresh per row
at a time, no timeout), so the client sees the new copy on its next request.
A failed refetch, or one upstream answers with not-found, leaves the stale
row in place. Only ids with no row (or a card-only row on a detail request)
wait on upstream. Card batches look ids up one by one
(`metadata/fetchEach.ts`), so one bad id never sinks the rest. TV detail is the
expensive one: show + aggregate_credits/videos appends + `content_ratings` +
one `/tv/{id}/season/{n}` call per season (specials = season 0), all cached
into `tv_metadata.seasons` as the episode catalog. The TV card also carries
TMDB's `nextEpisodeToAir` (free with the base `/tv/{id}` call), and a
collection's optional `isExpired` hook lets a row expire before the TTL —
TV uses it to refetch once that next episode has aired. The TV card's
`firstAirDate` (TMDB's full premiere day) drives its release state. `GET
/api/tv/schedule?ids=&from=&to=` is a cache-only (never calls TMDB) read of
dated episodes across those cached catalogs + card next-episodes; it feeds
the Calendar screen (`features/calendar/`), which merges it with release
dates from the local caches (game `firstReleaseDate`, movie `releaseDate`,
book `publicationDate` — cards store full ISO days, the UI derives years)
and `completions` (placed on the viewer's local day).

Client-side, only the **card** projection is persisted, into local-only
(never-replicated) RxDB collections (`client/src/db/*Cards.ts`):
`Library.tsx` subscribes to all four so the grid renders offline, and
refetches `/api/<medium>?ids=` per media type present on mount to keep them
warm. The **detail** tier is never persisted client-side — detail screens
always fetch fresh and call the card upsert on success (each `*Detail`
structurally contains every card field).

**Unreleased shelf.** `features/media/release.ts` is the one place a
title's release day and state (`released | upcoming | tba`) are derived
from its card: games logged on specific `platforms` use the earliest
release among those platforms, TV with no date is TBA only when TMDB's
status says it hasn't aired, and missing metadata always counts as
released. `Library.tsx` moves _wishlisted_ (not backlogged) unreleased
titles from Planned into an Unreleased section below it, using the local
day from `useToday()`; this is view-only and never touches synced state.
Because the Library only refreshes cards when open, the server's
`metadata/releaseWorker.ts` refetches stale planned cards near release
(or missing/dateless) hourly, so the iCal feed and reminders stay current
too.

**TV progress.** The TV card also carries TMDB's `lastEpisodeToAir` (with
`episodeType`: standard/mid_season/finale) and `airedEpisodes` (regular
episodes aired so far, unlike `numberOfEpisodes`, which counts announced
ones). `shared/src/tvProgress.ts` `tvWatchState()` turns those plus
`watchedEpisodes` into `behind | caught-up | season-over`, ignoring TMDB's
series status. Client episode toggles (`deriveEpisodeWatch`), Home's
"+N caught up" tile / the Caught up list (`media/caughtUp.ts`), and the
server's hourly `tv/progress.ts` pass (run by the release worker and after
imports) all use it. The server pass is edge-triggered through the
server-only `tv_progress` table, so it never fights a manual status. See
`docs/integrations.md`.

**Guest shelf.** Logged-out visitors use every screen except Settings
against a separate local-only database (`getDatabase("guest")`), so signing
out never exposes the owner's library and guest items never sync.
`useLibraryData` snapshots are scoped per database for the same reason. An
empty guest Home offers a demo shelf (`features/demo/demoShelf.ts`) whose
card metadata is a bundled fixture, because anonymous catalog reads share a
10-unit-per-minute quota; for guests `refreshCardCaches` only fetches
missing or week-old cards, at most ten per pass. Regenerate the fixture
with `node scripts/demo-fixture.mjs` against a running, signed-in dev
server; `demoShelf.test.ts` keeps it aligned with `DEMO_ITEMS`.

Images: IGDB covers go through the server proxy (`/api/images/...`,
`images.ts` `gameImageUrl()`); TMDB posters/backdrops/stills load directly
from `image.tmdb.org` via `tmdbImageUrl(path, size)`; Goodreads covers are
full gr-assets URLs loaded directly.

**Cover placeholders.** Every card and search-result DTO carries an
optional `coverHash` (base64 ThumbHash, `shared/src/covers.ts`) that the
client paints behind the cover `<img>` until it loads
(`images.ts` `coverPlaceholderStyle()`, used by `GameCover`/`MediaCover`).
The server keeps hashes in the shared `cover_hashes` table, keyed by a
size-independent cover key (`covers/coverKeys.ts`, e.g. `igdb:co4hni`,
`tmdb:/abc.jpg`), so refetching a card never discards its hash.
`registerMetadataRoutes` attaches known hashes to every card, detail and
search response; card and detail responses also queue unhashed covers on
`covers/coverHashes.ts`'s background queue (fetching the smallest upstream
variant, then `sharp` + `thumbhash`). Search never queues, and no response
waits on hashing, so a new cover's hash reaches the client on its next card
refresh. The queue is inert until `index.ts` starts it, so tests never fetch
images. Failed covers retry after a day.

### Domain model

`LibraryItem`: `id` (`${mediaType}:${sourceId}`), `mediaType` (`game | movie
| tv | book`), `sourceId` (IGDB / TMDB / Goodreads-legacy numeric id,
stringified), `title` (see below), `status`, `progressFormat`/`progressValue`, `platforms`
(games only, else `[]`), `storefront`
(games only: the PC store it was bought on, from shared `STOREFRONTS`; when
the cover's platform is the owner's PC/Mac/Linux/DOS copy it swaps the case
for that store's strip, set by the Store picker and by Steam imports), `rating` (half-stars 0.5–5), `excitement`
(int 1–4 or null: the planned-item "before" counterpart of rating, labelled
in `media/status.ts`, kept but hidden outside the planned group, never
written to `activity`), `completions`, `notes`, `watchedEpisodes`,
`addedAt`/`updatedAt` (ms epoch).

- **Title snapshot** (`title`): the one piece of catalog data that syncs.
  It is the title as known when the item was added, so an item that just
  synced (a fresh sign-in) or was just imported shows its name before any
  card is cached. Display goes card name → `title` → source id
  (`media/useLibraryData.ts` `cardName`); the card stays authoritative, so
  the snapshot is never refreshed for upstream renames. Every writer sets
  it: `newLibraryItem` from the `LogTarget` name, imports from the cached
  card or the source's title, the demo shelf from its fixture, CSV from its
  `title` column. `""` means unknown: the server fills it on push from the
  stored row or its metadata cache (`SyncCollection.prepare`), migration 29
  backfilled it, and the release worker's hourly pass
  (`metadata/itemTitles.ts`) titles the rest. A server-side fill bumps
  `seq` but never `updatedAt`, and imports never write for a title alone.

- **Completion and watch moments** (`shared/src/moments.ts`): each
  `completions` entry and each `watchedEpisodes` value is a `Moment`, either
  a UTC instant (`Date#toISOString()`) when the time is known or a bare
  `YYYY-MM-DD` local day when only the day is (pre-v10 data, a picked day,
  a release-date completion; episodes also allow `""` for unknown). **An
  instant is when the user _finished_** the film, episode, book or game,
  never when they started. For books and games the start of the final
  session is meaningless and unknowable, so "finished" is the one definition
  that works for every medium. Only the client turns
  instants into days (`momentDay`, `momentSortKey`/`compareMoments` for
  ordering), in the viewer's zone; server code must never derive a local
  day from an instant (the server may think it is in UTC). The iCal feed
  emits timed completions as timed events for the same reason. Imports
  merge with `imports/merge.ts` `mergeCompletions`: a source instant
  replaces a bare day it could fall on in some zone (`dayCouldHold`)
  instead of duplicating it.

- **Statuses are media-neutral canonical terms**: `wishlisted | backlogged |
active | paused | dropped | finished | completed`. Per-media display
  wording and which subset a media type exposes live client-side in
  `features/media/status.ts` (`STATUS_LABELS`, `STATUSES_BY_MEDIA`) — e.g.
  `active` renders as Playing/Watching/Reading, `finished` as
  Beaten/Watched/Read; only games expose `completed` (100%). `status` is
  deliberately a plain string in the RxDB schema (enum lives only in zod) so
  adding a status never forces a schema version bump.
- **Progress logs** (`progressFormat`/`progressValue`): allowed formats per
  medium via `LOG_FORMATS_BY_MEDIA` — games `hours|percent`, books
  `pages|percent|hours`, movies **none** (binary watched/unwatched), TV
  **none** (derived). An empty format list means the UI shows no manual
  progress editor.
- **TV progress is derived state**: `watchedEpisodes` holds episode keys
  (`episodeKey(season, episode)` → `"s1e3"`); progress = watched non-special
  keys / `numberOfEpisodes` from TV metadata (season 0 = TMDB's Specials,
  toggleable but excluded from the ratio). It lives on the synced
  `LibraryItem` (whole-doc LWW — a deliberate simplicity tradeoff for a
  single-user app), while the episode _catalog_ lives in TV detail metadata.

**Automatic lists.** `features/lists/automaticLists.ts` defines every list
as a predicate over `LibraryItem` (plus a `now`/`today` clock): one per
status, one per meta-status group (the finished bucket is titled "Done"
since it also holds `dropped`), smart lists (up next — planned items with
excitement ≥ 3, sorted by excitement — recently finished, needs a rating,
top rated, gathering dust, revisited) and one game-only list per
logged platform. Membership is computed client-side from the whole library
(`media/useLibraryData`), so lists need no schema, sync, or server work.
View state lives in the URL, falling back to a per-list `localStorage`
preference, then the list's defaults (`listViewState.ts`). Home's section
headers link to the matching group list ("See all").

**Tsundone (year in review).** `features/tsundone/buildTsundone.ts` turns
the whole library plus the card caches into an ordered list of slides for
one year, computed client-side (viewer's local days, no schema or sync)
and leaving out any slide without enough data. Episode days are
split by the span of their timestamps into real binges and bulk-marking
("paperwork"); completions dated 1970 are import placeholders and never
count. `clock.ts` collects what has a trustworthy clock time (finishes,
episodes, game/book progress updates): it skips bulk runs and any activity
whose id contains `:`, which only server-side writers produce, since those
carry the import's run time. `timeSpent.ts` keeps logged hours apart from IGDB
estimates; episode lengths come from `GET /api/tv/runtimes?ids=`, a cache-only
read of the stored catalogs. `persona.ts` scores habits against thresholds.
Each slide repaints the theme tokens via `[data-slide]` in `index.css`,
including the validated `--medium-*` chart colors. `?slide=rate` is the
rate-the-unrated flow, the only part that writes. `edition.ts` owns which years have an edition and when the Home
parcel shows (December 26 to January 31); the Logbook always links the
latest one. `App.tsx` renders this route without the sidebar. The share card
(`shareCard.ts`) draws spines in cover-hash colors, not covers, because
cross-origin images would block exporting the canvas. Copy teases the pile,
never the owner's taste.

## Key Directories

- `packages/shared/src` — canonical doc types, RxDB schema, zod validation, conflict handler. Touch this first when the `LibraryItem` shape changes.
- `packages/client/src/db` — RxDB setup (database, collections, replication, per-medium `*Cards.ts` local card caches). The caches have no server-sync counterpart by design.
- `packages/client/src/features/*` — one directory per screen (`library`, `search`, `detail`) plus `media/` (the shared status/log editing layer + per-media labels) and `games/` (game-only cover/platform visuals); each screen owns its own effects/local state, no shared feature-level state store.
- `packages/server/src/sync` — generic pull/push/stream machinery, keyed by a `SyncCollection<TDoc>` descriptor; today only `library_items` uses it.
- `packages/server/src/db` — Kysely + better-sqlite3, numbered migrations, seq counters.
- `packages/server/src/{igdb,tmdb,goodreads,justwatch}` — external API clients (throttling, retries, card/detail field handling per source).
- `packages/server/src/{games,movies,tv,books}` — cache-first metadata endpoints per medium; row↔DTO mappers and upsert helpers live in each `routes.ts`.
- `packages/server/src/auth` — per-user password/session auth.
- `scripts/` — dev-only Node scripts (`seed.mjs`, `screenshot.mjs`, `demo-fixture.mjs`) that drive a _running_ dev instance; not part of the build.

## Development Commands

Run from the repo root (pnpm workspaces + Turbo):

- `pnpm dev` — Turbo runs all three packages: `shared` (tsup watch), `server` (`tsx watch`, port `SERVER_PORT`/`PORT`, default 3001), `client` (Vite, port `CLIENT_PORT`, default 5173, proxies `/api` → `SERVER_PORT`). Set `SERVER_PORT`/`CLIENT_PORT`/`DATA_DIR` (and re-run `pnpm seed`) to spin up an independent, fully isolated dev stack — e.g. one per agent working in parallel; the client's IndexedDB is already origin-scoped, so distinct `CLIENT_PORT`s isolate browser state for free. These vars only reach the tasks because they're listed in `turbo.json`'s `globalPassThroughEnv` (Turbo 2 strict env mode strips everything undeclared) — add new env vars there or they'll silently vanish inside `pnpm dev`.
- `pnpm build` — builds `shared` → `client` → `server` in dependency order (Turbo `dependsOn: ["^build"]`).
- `pnpm typecheck` — `tsc --noEmit` across packages (also gated on `^build`, since client/server import the built `@tsundo/shared`).
- `pnpm test` — Vitest. Real tests live in `packages/shared` (contract/validation/conflict) and `packages/server` (`igdb/rank.test.ts`); all packages run `vitest run` and fail for an empty suite.
- `pnpm lint` — ESLint across all three packages (TypeScript recommended rules and React hook checks), with zero warnings allowed.
- `pnpm format` — Prettier across supported repository files; `pnpm format:check` verifies formatting in CI. Uses Prettier defaults and `.prettierignore`.
- `pnpm seed` (`scripts/seed.mjs`) — claims the first account (password `adminadmin`, the dev convention; set `TSUNDO_PASSWORD=admin` for stacks seeded before passwords needed 8 characters) against a running server, resolves a mix of real games, movies, TV shows, and books through the server's own per-medium search routes (so seeded items get real cover art), then pushes them through `/api/sync/library_items/push` (the TV seed includes a few `watchedEpisodes`). Card metadata is _not_ pre-warmed by seeding — the client populates its local caches on first `Library.tsx` mount; the very first book/movie cards can take a couple of seconds to appear while the server fetches upstream. Idempotent: re-running skips ids already present. Needs the server up (`pnpm dev`) plus `IGDB_CLIENT_ID`/`IGDB_CLIENT_SECRET` and `TMDB_TOKEN` set; targets `http://localhost:$SERVER_PORT` (default 3001) unless `TSUNDO_SERVER_URL` is set; `TSUNDO_PASSWORD` overrides the claimed/expected password.
- `pnpm screenshot [path] [route]` (`scripts/screenshot.mjs`) — opens the client in headless Chromium (Playwright), signs in if needed, waits for the library grid (or empty state) to settle, optionally navigates to `route` (e.g. `/lists/dropped?type=game`), and saves a PNG (default `scripts/screenshot.png`). Needs the client up too; targets `http://localhost:$CLIENT_PORT` (default 5173) unless `TSUNDO_CLIENT_URL` is set; `TSUNDO_PASSWORD` overrides the expected password.

Typical flow for a task that needs to look at the UI: `pnpm dev` in the
background, then `pnpm seed`, then `pnpm screenshot [path]`.

Per-package equivalents also exist (`packages/<pkg>` + `pnpm dev|build|test|typecheck`); server also has `pnpm start` (`node dist/index.js`, runs the built output) and `pnpm cli <command>` (account commands from source).

## Code Conventions & Common Patterns

- **Shared contract first.** Any change to a synced shape touches `packages/shared/src` (type, RxDB schema, zod validator if pushed, conflict handler, barrel export, `contract.test.ts`), then both client (`db/collections.ts`) and server (a `sync/*.ts` descriptor, a migration if columns change). Metadata DTOs (`shared/src/{metadata,movies,tv,books}.ts`) are lighter-weight — plain HTTP types, no zod validator, RxDB schema, or conflict handler needed since they're never client-written.
- **snake_case DB, camelCase TS.** Kysely table interfaces (`db/types.ts`) are snake_case; wire/doc types are camelCase. Mapping is centralized in small row↔doc functions (`sync/row.ts` for `library_items`; each medium's `routes.ts` mappers for metadata) rather than scattered inline.
- **Dependency injection via optional param.** Route registration functions take an optional `database` param defaulting to a module-level singleton (`registerAuthRoutes(app, database = defaultDb)`, `registerGamesRoutes(app, database = defaultDb)`) — enables passing a test DB instance without a DI framework.
- **Generic-over-collection sync.** `SyncCollection<TDoc>` (`sync/collection.ts`) is the seam for adding a new read-write synced collection: implement `parse`/`fetchSince`/`fetchById`/`upsert`, then one `registerSyncRoutes(app, coll)` call mounts `/api/sync/<name>/{pull,push,stream}`. Not every collection needs this — metadata caches are server-owned, deterministic, and never client-written, so they're plain HTTP + local-only client caches instead (see "Metadata" above).
- **Error handling.** Hono handlers return `c.json({ error: "..." }, status)` for expected 4xx cases rather than throwing; unexpected errors bubble to a 500. Server-internal helpers throw descriptive `Error`s (e.g. `"IGDB rate limit exceeded"`, `"Postgres is not implemented yet"`).
- **Async.** `async`/`await` throughout; no raw `.then()` chains except isolated cases (`Promise.withResolvers()` for the IGDB throttle queue and scrypt promisification).
- **Migrations are append-only.** `db/migrations.ts` is a numbered `Migration[]` array bookkept in a `migrations` table — add a new numbered entry, never edit a shipped one (contrast with RxDB's `migrationStrategies`, which is a separate, currently-empty seam in `shared/src/schema.ts`).
- **Shelfie → Tsundo rename shims.** The app was called Shelfie. Two one-time shims keep old installs working: `server/src/db/index.ts` `adoptLegacyDatabase()` renames a leftover `shelfie.sqlite` (+ WAL/SHM) in `DATA_DIR`, and `client/src/legacyStorage.ts` (first import in `entry.client.tsx`) moves `shelfie.*`/`shelfie:*` localStorage keys to `tsundo` (and then to their per-user places). The old `shelfiedb` IndexedDB is not migrated: the owner database re-pulls from the server. Keep every other identifier on the `tsundo` name.
- **State management (client).** No global store, no React Query. RxDB is the reactive data layer (`collection.find().$` subscriptions via `useEffect`); everything else is local `useState`/`useEffect` per feature screen, with a `let active = true` unmount guard pattern on async effects.
- **Scrolling and long lists (client).** The document scrolls, not App's `<main>` (the sidebar and phone header are `sticky`), so react-router's `<ScrollRestoration />` in `root.tsx` restores positions on back/forward. Don't add inner scroll containers for whole pages. Window any list that can grow with the library (the logbook feed is the reference) with `useWindowListVirtualizer` from `components/virtualList.ts` (`@tanstack/react-virtual`'s window virtualizer, measured rows, `scrollMargin` for content above the list) instead of rendering every row.
- **Routing (client).** react-router v7 **framework mode** (`@react-router/dev`): file-route config in `src/routes.ts` (`index`/`route`/`layout` helpers), typegen via `react-router typegen` (wired into the `typecheck` script). Routes: `/`, `/search`, `/games/:slug`, `/movies/:id`, `/tv/:id`, `/books/:id`, `/people/:id`, `/logbook`, `/tsundone/:year?` (`?slide=`), `/u/:username`, `/calendar` (`?month=YYYY-MM`), `/lists`, `/lists/:listId` (`?type=&view=&sort=&dir=&group=`), `/recommendations`, `/settings`, catch-all → `/`.
- **Adding a media type.** Widen `MEDIA_TYPES` + zod, add per-media label/subset entries in `features/media/status.ts` and `LOG_FORMATS_BY_MEDIA`, add shared card/detail DTOs, a server client + `<medium>/routes.ts` + metadata table migration, a client `*Cards.ts` cache + collection, a detail screen + route, a Search tab, and Library href/caption/refresh branches. Statuses themselves need no schema bump.
- **Auth (client).** Never call bare `fetch` for `/api/*` — use `authFetch()` (`auth.ts`), which attaches the tab's bearer token and treats a 401 (not 403) as session loss (`onSessionLost` in `session.ts`).
- **RxDB doc mutation.** Use `item.incrementalPatch({...})` for updates (see `media/LogModal.tsx`), not manual field assignment — mirrors the "bump-then-remove" style needed for RxDB revisions to stay consistent with LWW conflict resolution.

## Important Files

- `packages/shared/src/types.ts` — canonical `LibraryItem` shape; change here ripples everywhere.
- `packages/shared/src/conflict.ts` — the LWW algorithm all sync correctness depends on.
- `packages/server/src/app.ts` — route wiring order (auth routes before the auth gate; static-file serving must stay last).
- `packages/server/src/db/migrations.ts` — schema history; append new migrations here.
- `packages/server/src/igdb/client.ts` — all outbound IGDB calls, rate limiting, retry-on-401; `CARD_FIELDS`/`DETAIL_FIELDS` query splitting and the `igdbFetch(url, body)` seam that lets a second endpoint (`game_time_to_beats`) share the same throttle/auth/retry plumbing.
- `packages/server/src/tmdb/client.ts` — all outbound TMDB calls (movies + TV, search/card/detail, per-season episode fetches, throttle + 429 handling).
- `packages/server/src/goodreads/client.ts` — Goodreads autocomplete search + book-page detail lookup (AppSync GraphQL fallback, which Goodreads' WAF only tolerates a few times a minute even with a browser User-Agent), 1s+jitter politeness throttle, `GoodreadsBlockedError` + per-route cool-down on WAF challenges, hard-fail on AppSync 401/403 (key rotated).
- `packages/server/src/{games,movies,tv,books}/routes.ts` — per-medium card/detail row↔DTO mappers, upserts, `METADATA_TTL_MS` staleness checks, and the `/api/<medium>` handlers.
- `packages/client/src/db/{gameCards,movieCards,tvCards,bookCards}.ts` — the local-only offline card caches: schema, card→doc projection, upsert helpers.
- `packages/client/src/features/media/status.ts` — per-media status labels (`STATUS_LABELS`), exposed subsets (`STATUSES_BY_MEDIA`), completion-date prompts.
- `packages/client/src/features/media/libraryActions.ts` — `LogTarget` + `newLibraryItem()`, the single choke point every add-to-library path goes through.
- `packages/client/src/db/replication.ts` — client-side RxDB replication wiring against the sync routes.
- `packages/client/src/auth.ts` — `authFetch()`, the required wrapper for all authenticated client requests.
- `.env` (root, gitignored) — `IGDB_CLIENT_ID` / `IGDB_CLIENT_SECRET` / `TMDB_TOKEN` (TMDB API Read Access Token, Bearer). Optional: `GOODREADS_APPSYNC_KEY` (overrides the built-in AppSync api key if Goodreads rotates it) and `GOODREADS_USER_AGENT` (the browser User-Agent sent on the AppSync fallback, for when the built-in one ages out). Server also reads `REGISTRATION` (`closed`, the default, or `open`; anything else fails boot), `OIDC_ISSUER`/`OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET`/`OIDC_LABEL` with `PUBLIC_URL` (all but the label or none, else boot fails), `SERVER_PORT` (falls back to `PORT`), `DATABASE_URL`, `DATA_DIR`, `STATIC_DIR`; client (`vite.config.ts`) reads `CLIENT_PORT` and `SERVER_PORT` for its own port and proxy target (all optional, sensible defaults). `.env.example` (root, committed) is the template — `cp .env.example .env` and fill in real values.
- `turbo.json` — task graph (`build`/`typecheck`/`lint` depend on `^build`; `test`/`dev` don't) + `globalPassThroughEnv` (the allowlist that lets `SERVER_PORT`/`DATA_DIR`/API keys reach tasks under Turbo 2 strict env mode).

## Runtime/Tooling Preferences

- **Node ≥ 22** (`engines.node` in root `package.json`); **pnpm 11.5.2** pinned via `packageManager`. Not a Bun project.
- pnpm workspaces (`pnpm-workspace.yaml`: `packages/*`) + Turbo 2.x for task orchestration — always run scripts through the root `pnpm <script>` (Turbo) rather than `cd`-ing into a package, unless iterating on one package only.
- Native/postinstall scripts are gated by pnpm; `better-sqlite3` and `esbuild` are pre-approved under `allowBuilds` in `pnpm-workspace.yaml`. If a native dep won't load, check it's approved there and `pnpm rebuild <pkg>`.
- No path aliases anywhere (`tsconfig.base.json` and every package tsconfig) — cross-package imports go through the `@tsundo/shared` workspace package name, never TS `paths`.
- TypeScript is strict everywhere (`strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` in `tsconfig.base.json`).
- ESLint uses `eslint.config.js`: recommended TypeScript rules and React hook checks; package lint scripts reject warnings.
- CI (`.github/workflows/ci.yml`) gates every PR: a `checks` job runs `pnpm typecheck` → `pnpm lint` → `pnpm format:check` → `pnpm build` → `pnpm test` across the workspace, then a `docker` job builds the Docker image (no push) on PRs and publishes it to GHCR (`ghcr.io/<repo>`) on pushes to `main` via `macbre/push-to-ghcr`. `Dockerfile` (root) is a multi-stage build — deps → build (Turbo `shared`→`client`→`server`) → `pnpm deploy` a prod-only server bundle → a slim runtime stage that serves the built client (`STATIC_DIR=./public`) and API from one container/port (`3001`), persisting SQLite to a `/data` volume. `docker-compose.yml` + `.dockerignore` also live at root; `aside`'s prod deployment patterns (single-container Docker build, `STATIC_DIR` static serving) are the ones this Dockerfile follows.

## Testing & QA

- **Framework:** Vitest, hoisted once as a root devDependency, invoked per-package as `vitest run`. No `vitest.config.*` anywhere — defaults pick up colocated `*.test.ts` files.
- **Coverage today:** `packages/shared` — `conflict.test.ts` (LWW resolution + equality), `validation.test.ts` (zod bounds/regex/enum checks incl. mediaType/watchedEpisodes), `contract.test.ts` (zod ↔ RxDB schema field alignment + migration strategies, the shared-contract guardrail); `packages/server` — `isolation.test.ts` (two users against every user-scoped route, feed, stream and worker), `auth/signup.test.ts`, `auth/sso.test.ts` (single sign-on against an in-process provider), `auth/cli.test.ts` (the CLI beside a running server), `db/migrations.test.ts` (upgrading a populated database), plus colocated suites per area. Client tests cover CSV import, calendar helpers, library sorting/progress, auth races, replication staying bound to its user, card-cache lifecycle, and recommendation ranking. Empty suites fail.
- **Running tests:** `pnpm test` (all packages via Turbo) or `pnpm --filter @tsundo/shared test` for just shared.
- **Manual/visual verification:** for client-visible changes, prefer the `pnpm seed` + `pnpm screenshot` flow over writing new tests from scratch — it exercises the real auth + sync + IGDB path against a running dev instance and is the fastest way to confirm a UI change actually rendered.
- When adding tests for new shared-contract fields, follow the existing pattern: extend `validation.test.ts` for the zod boundary, `contract.test.ts` for schema/zod alignment, and `conflict.test.ts` if the field affects conflict resolution.

## Integration additions

See `docs/integrations.md` for public browsing quotas/CORS, where to watch (JustWatch with TMDB fallback), private iCal feeds,
the token-gated public logbook feed and public profiles (`server/src/logbook/`, any-origin CORS on `/api/public/*`;
`logbook_feed.profile_enabled` publishes `/u/:username`, and unknown, feedless and hidden users must stay the identical 404),
Apprise reminders, scheduled Trakt/BookOrbit/Steam imports, and recommendations.
Integration state is server-only (`calendar_subscription`, `logbook_feed`, `notification_settings`,
`notification_deliveries`, `import_connections`, `import_book_links`,
`import_settings`, `import_items`); each table is
keyed by user, and it never enters RxDB replication. Imports queue first-in, first-out across users and
sources, one at a time (`imports/service.ts`); a user's source holds at most one place. Every import source implements `ImportAdapter` (`server/src/imports/types.ts`,
registry in `sources.ts`); an `ImportPolicy` (`shared/src/imports.ts`, the user's
default or a per-source override) filters entries by bucket, add/update, status
changes, since day, and media type. BookOrbit imports use its official API with a user API
key and match books to Goodreads in `server/src/imports/bookLinks.ts`, preferring
BookOrbit's own Goodreads ID mapped to the work's best edition.
The release refresh worker (`metadata/releaseWorker.ts`) follows the same rule.
Workers start only in `server/src/index.ts`, not `createApp()`, and stop with a
bounded shutdown so SSE clients cannot hold container termination indefinitely.
