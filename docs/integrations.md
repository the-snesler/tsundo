# Integrations and public browsing

All integration settings require a session, belong to the signed-in user, and are
stored only on the server. They do not enter RxDB replication or CSV library exports. Back up the
SQLite database to preserve connections, calendar token hashes, and delivery
history. Stored source credentials and Apprise destinations are hidden in API
reads and the Settings page; they are plaintext in SQLite, so protect backups.

## Browser access and deployment

Search, card lookups, media detail pages (including where to watch) and actor pages are public. Library documents,
TV schedules for your collection, sync, and settings require login. Guests get
their own shelf in a separate, never-replicated browser database
(`tsundodb-guest`): they can log titles and use Home, lists, the logbook,
the calendar (release dates only), and recommendations, or load a demo shelf
whose card metadata ships with the client (`features/demo/`), so it costs no
catalog quota. Guest card refreshes only fetch missing or week-old cards, ten
at most per pass. Logging out hides the user's library and stops
replication; its data stays on the device for offline use after signing in
again. Several people can share a browser: each user has a separate database and
preferences there. Signing out does not erase them, so on a computer you do not
trust, clear the site's data as well. Guest items never reach the server.

Login, setup, sign-up, and credential-change attempts are limited to five per minute
per client address; linking an account by password after single sign-on counts as
a login. Anonymous catalog reads share a ten-unit quota per minute:
search, detail and where-to-watch reads cost one, and card batches cost one per
distinct identifier (maximum ten). A 429 response includes `Retry-After`. These in-memory quotas
reset on server restart and are designed for Tsundo's single-process model.

CORS defaults to the request's own origin. If you host the browser frontend
separately, set `CORS_ORIGIN` to its exact origin, for example
`https://tsundo.example.com`, without a trailing slash or path. Wildcards are
rejected. The normal Vite proxy and single-container deployment need no override.

Rate limits use the socket address by default. Behind a reverse proxy, set
`TRUST_PROXY=1` only when the proxy overwrites `X-Forwarded-For` and the server
cannot be reached directly by untrusted clients. Tsundo uses the final address
in that header. Otherwise clients behind the proxy share the same quota.

## Accounts

The first visitor to a new instance sets up the first account. After that,
registration is closed: nobody can create an account unless you set
`REGISTRATION=open` and restart the server. The login screen then links to
sign-up. Set it back to `closed` once your friends are in; existing accounts are
unaffected. Any other value stops the server from starting. New usernames are 2
to 32 letters, digits, hyphens or underscores, unique whatever their case, and
new passwords need at least 8 characters.

There is no admin page or password reset by email. Use the command line that
ships with the server, which is safe while the server is running:

```sh
docker compose exec app node dist/cli.js list-users
docker compose exec app node dist/cli.js reset-password sam
docker compose exec app node dist/cli.js delete-user sam --yes
```

- `reset-password` prints a new random password and signs the user out
  everywhere; they can change it in Settings. To choose it yourself, pipe it in:
  `… | docker compose exec -T app node dist/cli.js reset-password sam --password-stdin`.
  A linked single sign-on login keeps working. If someone else may have linked
  it, unlink it in Settings after resetting the password.
- `delete-user` removes the account with its library, feeds, reminders and
  imports. It cannot be undone, so back up the database first. Copies already in
  that person's browsers stay there but no longer sync. After the last account
  is deleted, the next visitor can set up a new first one.

Without Docker, run `node dist/cli.js` in the server's directory with the same
`DATA_DIR` or `DATABASE_URL` as the server.

## Single sign-on

People can log in through authentik or another OpenID Connect provider, next to
their password. Set these and restart the server:

| Variable                               | Value                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUBLIC_URL`                           | Where browsers open Tsundo, such as `https://tsundo.example.com`, without a path. With a separate `CORS_ORIGIN`, where they reach the server's `/api`. |
| `OIDC_ISSUER`                          | The provider's issuer, exactly as it publishes it.                                                                                                     |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | From the provider.                                                                                                                                     |
| `OIDC_LABEL`                           | Optional name for the button, "Log in with …". Default `SSO`.                                                                                          |

The server does not start with only some of the required ones. It does start when
the provider is down: password logins keep working, and the button says so until
the provider answers again. Open Tsundo at `PUBLIC_URL`; single sign-on does not
work at other addresses of the same server, such as its LAN IP.

- The first account on an instance is always set up with a password.
- Someone new chooses between a new account and linking the one they have, by its
  password. **Anyone the provider lets through can create an account, also while
  `REGISTRATION=closed`**, so restrict access there.
- Accounts are never matched by email. Tsundo ignores `email_verified`, which
  authentik reports as false by default since 2025.10. The email is only stored
  and shown in Settings.
- Settings, Account links and unlinks a login. Linking asks for the current
  password. An account made by single sign-on
  has no password; its owner can set one there, and must before unlinking.

### authentik

1. In the admin interface, open **Applications > Applications** and create an
   application together with a provider. Name it Tsundo, with the slug `tsundo`.
2. Choose **OAuth2/OIDC** as the provider type, and set:
   - **Authorization flow**: the implicit consent one, unless users should confirm
     each login.
   - **Client type**: Confidential. Copy the client ID and secret.
   - **Grant types**, where shown: Authorization Code. Tsundo uses no other.
   - **Redirect URI**: strict,
     `https://tsundo.example.com/api/auth/oidc/callback` (your `PUBLIC_URL`
     followed by `/api/auth/oidc/callback`). For `pnpm dev`, that is
     `http://localhost:5173/api/auth/oidc/callback`.
   - **Signing key**: any certificate, such as the self-signed one that comes with
     authentik. Without one, tokens are signed with HS256, which Tsundo refuses.
   - **Scopes**: keep the defaults `openid`, `email` and `profile`.
   - **Subject mode**: keep the default, and do not change it later. Another mode
     makes everyone look like someone new.
3. Restrict who may log in: bind the groups or users to the application under
   **Policy / Group / User Bindings**. Without bindings, every authentik user has
   access.
4. Configure Tsundo:

   ```sh
   PUBLIC_URL=https://tsundo.example.com
   OIDC_ISSUER=https://auth.example.com/application/o/tsundo/
   OIDC_CLIENT_ID=…
   OIDC_CLIENT_SECRET=…
   OIDC_LABEL=authentik
   ```

   By default each provider has its own issuer, containing the application's slug
   and ending in a slash. The slash matters. The provider's page shows it as
   **OpenID Configuration Issuer**.

The Tsundo server itself must be able to reach the issuer URL. When something is
wrong, its log has a line starting with `[sso]`; a wrong issuer is answered with
the right one.

**Disabling someone in authentik, or removing their binding, blocks new logins but
does not end their current Tsundo sessions**, nor a password they have set here.
To shut them out at once, also run `reset-password` for them (see
[Accounts](#accounts)) and keep the new password to yourself.

### Turning it off or moving it

Linked logins belong to the issuer. After removing the settings, or changing the
issuer (also by renaming the authentik application's slug), people without a
password cannot get in. The server names them in its log at startup, and
`list-users` shows how each account can log in. Give them a password with
`reset-password`; they can then link the new login in Settings.

## Calendar subscriptions

In Settings, create a calendar subscription and copy its private URL into your
calendar application's “subscribe by URL” control. The feed includes release
dates, TV episode air dates, and completion history from your collection.
Events are all-day entries. Stable identifiers allow clients to update moved
release dates. Dropped items retain completion history but omit future releases.

The URL contains a secret independent of your login session. It is shown only
when created; the server stores its hash. Anyone with the URL can read the feed.
Generate a replacement or revoke it in Settings to invalidate the previous URL.
Calendar applications choose their own refresh interval.

The feed and release reminders use cached metadata and never call catalog APIs.
Opening Tsundo refreshes owned cards; viewing a TV show refreshes its season
catalog. Dates unknown to the cache cannot appear until that metadata is fetched.
While the server runs, an hourly job also refreshes planned titles' cards,
whether missing or dateless, or releasing within the next sixty days or the
past week, up to twenty-five per medium per pass. Cards within thirty days of
release refresh daily, so moved dates reach the feed and reminders without
opening the app. The same job titles library items that have no title yet
(see `LibraryItem.title`), fetching up to twenty-five missing cards per medium
per pass.

## Public logbook feed

To show your logbook on another site, create a feed URL under Settings →
Public logbook feed. It is off until you do. `GET /api/public/logbook/<token>`
returns the same entries as the Logbook screen, newest first: completions,
plus each show's episodes collapsed into one entry per day.

```json
{
  "entries": [
    {
      "id": "episodes:tv:1396:2026-03-02",
      "kind": "episodes",
      "mediaType": "tv",
      "title": "Breaking Bad",
      "date": "2026-03-02",
      "at": "2026-03-02T21:00:00.000Z",
      "coverUrl": "https://image.tmdb.org/t/p/w342/abc.jpg",
      "url": "https://www.themoviedb.org/tv/1396",
      "rating": 4.5,
      "episodes": "S1E1–E2",
      "episodeCount": 2
    }
  ]
}
```

- `date` is the day in the `tz` query parameter (an IANA zone such as
  `America/New_York`, default `UTC`), which also decides how episodes group
  into days. `at` is the UTC instant when the time is known, else `null`.
- `coverUrl` points at the upstream CDN (IGDB, TMDB or Goodreads), so images
  never load from your Tsundo server. `rating` is in half-stars from 0.5 to 5,
  or `null`.
- `url` links to the title's page on IGDB, TMDB or Goodreads, the same
  pages the app's detail screens link to. It is `null` only for a game whose
  IGDB slug isn't cached yet.
- `limit` (1–200, default 50) and `type` (`game`, `movie`, `tv` or `book`)
  narrow the list.

Any origin may fetch the feed, so a browser can call it directly. Titles and
covers come from cached card metadata. A title whose card was never fetched
uses the title the item was added with, and only an item with neither
appears as "Untitled game" (or movie, show, book) until the app opens it.
Responses may be cached for five minutes, so generating a replacement URL or
revoking it takes up to five minutes to stop the old one. Anyone who reads
your site's source can see the URL. Fetch it from your site's build step or
server instead if you want to keep it hidden.

## Public profiles

`/u/<username>` shows a user's name and their latest 200 logbook entries to
anyone, signed in or not. It has exactly what the feed has, and is controlled
by “Public profile” in the same settings section. It is on for a newly created
feed and off for feeds created before profiles existed. A replacement feed URL
leaves it as it was, and revoking the feed hides it.

Unlike the feed's URL, a profile's address is no secret: it is the username, in
any case. Changing your username changes the address. Hiding a profile works
from the next request. A hidden profile, a user without a feed and a name nobody
has all give the same 404.

The page reads `GET /api/public/profile/<username>?tz=<zone>`, which returns
`{ "username", "entries" }` with the feed's entries. Changes to your library show
at once; a renamed title or new cover can take a minute. It is limited to sixty requests per minute per client address,
and like the feed it can be fetched from any origin.

## Apprise reminders

Run an [Apprise API server](https://appriseit.com/api/) reachable from Tsundo's
container. In Settings, enter its base URL (for example `http://apprise:8000`)
and destination URLs, one per line. Save and enable reminders, choosing zero
to thirty days before release. “Send test to saved destinations” explicitly
sends a test. Saving alone does not send a test.

Tsundo uses the stateless `POST /notify/` API. This first version supports API
instances reachable without HTTP authentication. Destinations support the
services configured in your Apprise installation. Blank destinations preserve
saved ones; entering replacements replaces the full list. Disable reminders
to stop delivery.

The worker checks once per minute using UTC days, sends up to five reminders
per pass, and persists deduplication and exponential retries (five attempts).
Unsent reminders are cancelled when an item is removed, its release date moves,
or the lead-time setting changes. Retries are retained within a three-day
lookback. A stopped server misses newly due reminders; it does not backfill
every release that passed during downtime. Keep Tsundo running for reminders.

## Import sources

Expand a source under Settings → Import sources, save its connection, and use
“Import now”. Jobs run on the server, so closing the browser does not cancel
them. Only one import runs at a time; others, including
other users', wait in the order they were started and show as running meanwhile. Last run counts, warnings, and errors
appear in Settings. Disconnect removes saved credentials and the schedule,
keeping imported library items.

Imports are additive and repeatable. New items use source statuses and progress;
existing items keep their notes, platforms, and nonempty rating. Completion
dates and episode watches are merged, missing progress is filled when its unit
matches, and Steam hours and BookOrbit percent progress may increase.
Soft-deleted items stay deleted. Imports never delete items missing from a
source. Malformed mapped documents roll back the library transaction. Server
writes use the normal library sequence cursor and notify connected clients
through SSE.

#### What to import

An import policy decides which source entries a run considers. “What to
import” in Settings holds the defaults; each source either follows them or
saves its own. Changes apply from the next run.

- **Buckets.** Every entry falls in one bucket by the status it maps to:
  completed (finished, 100%), in progress (active, paused), backlog, wishlist,
  or dropped. Entries in a disabled bucket are ignored entirely, neither added
  nor updated. A source only offers the buckets it reports: Steam has in
  progress (played) and backlog (never played); Trakt has completed (watched
  movies), in progress (shows with history), and backlog (watchlist);
  BookOrbit has all five. The defaults import completed and in-progress
  entries only.
- **Add new items** and **update existing items** are separate. With adding
  off, a run only refreshes titles already in the library; with updating off,
  it never touches them.
- **Change statuses.** With updating on, a source may move an existing item's
  status forward when the entry's status changes in the source: wishlisted to
  backlogged, in progress or done; backlogged to in progress or done; paused to active or done;
  active to done. Dropped, finished and completed items are never changed, and
  an active item is never paused. The server-only `import_items` table keeps
  the status each source last reported per item, so a status set by hand
  sticks until the source's status changes. With this off, the source only
  sets a new item's initial status.
- **Since.** Entries whose latest activity (Steam last played, Trakt watch or
  watchlist day, BookOrbit finish or status change) is before this day are
  ignored. Undated entries, such as never-played games, always pass.
- **Media types**, for sources that report more than one (Trakt).

Adapters apply the policy before their expensive per-entry lookups, so a
filtered Steam game costs no IGDB lookup and a filtered BookOrbit book no
Goodreads search. Filtered entries are reported as “left out”.

**Preview** runs the source and the policy without writing anything and shows
how many items each bucket would add or update; hover a count for sample
titles. A preview still saves BookOrbit book matches it makes. It is cleared
when the source or the defaults change, or after the next import.

Imports and client sync pushes serialize their collection writes so a pull
checkpoint cannot skip an edit that is still waiting to commit. Source HTTP
requests happen before that write queue. Card metadata warms in batches of
one hundred IDs per medium, so a large imported library stays within upstream
request limits; failed batches leave existing offline cards intact.

To run periodically, enable “Run periodically” and enter a five-field cron
expression in UTC: minute, hour, day of month, month, weekday. Examples:

- `0 3 * * *`: daily at 03:00 UTC.
- `0 */6 * * *`: every six hours.
- `30 8 * * 1-5`: weekdays at 08:30 UTC.

Numeric lists, ranges, and steps are supported; Sunday is 0 or 7. When both
day fields are restricted, either may match. Names and nonstandard cron macros
are unsupported. The worker checks every thirty seconds, claims each scheduled
minute once, and resets interrupted jobs on restart. It does not backfill
missed schedule times. Imports are bounded to 10,000 rows per source collection
and ten megabytes per HTTP response; oversized sources fail rather than silently
truncating their library. Existing metadata is warmed by the normal client flow
after sync.

### Trakt

Enter your profile slug and a Trakt API application's client ID. Public profiles
need no access token; private profiles need a valid bearer access token. This
version accepts an existing token and does not perform OAuth or automatic token
refresh. Replace expired tokens in Settings.

Movies and shows map through TMDB IDs. The adapter reads paginated watchlist,
history, and ratings, maps movie watches to completions, and records episode
watches on TV items, each with its exact time. A re-import upgrades completions and episode watches that only had a day,
including ones logged by hand, when the day matches, instead of adding
duplicates. Ratings only rate titles on the watchlist or
in the history: like Trakt, Tsundo treats a rating alone as neither a watch
nor a plan, so those titles are skipped with a warning. Episode and season ratings are skipped because
Tsundo stores one show rating. Unsupported entries or missing TMDB IDs are
reported as skipped, with separate warnings for each. Trakt's "date unknown"
watches (reported as 1970-01-01) import without a date or time. Show history imports
as watching; right after the import, the TV progress check below marks shows
whose season is over as watched. Because shows are classified before that
check, Trakt shows count as in progress for the import policy.

### TV progress

Whether a show is finished is decided from TMDB's episode data, never its
series status (which stays "Returning Series" across years-long gaps). The
rule lives in `shared/src/tvProgress.ts` and is shared by episode toggles in
the app, the caught-up tile, and the server:

- an aired regular episode is unwatched → watching;
- every aired episode watched and the latest is a `finale`, or a
  `mid_season` episode with nothing scheduled → watched (season over);
- every aired episode watched and the next one scheduled → watching, shown
  as "caught up" (Home collapses these into a "+N caught up" tile linking to
  the Caught up list);
- every aired episode watched, untagged, nothing scheduled → caught up, then
  watched after a 30-day grace period.

The server's hourly worker (`metadata/releaseWorker.ts`) runs
`tv/progress.ts` after the release refresh: it refreshes up to 50 stale TV
cards of watching/watched shows, finishes shows whose season ended (dated by
when the final episode was watched), and reopens watched shows that are
caught up mid-season or have an episode that aired after your last known
watch or completion date. The pass is edge-triggered: `tv_progress` stores
the state it last saw per item, and a status only changes when that state
changes, so a status you set by hand sticks until the show moves on. Paused,
dropped, and planned shows are never touched. Changes are logged as
`[tv-progress] <show> (tv:<id>): <from> -> <to> (<state>)`.

### BookOrbit

BookOrbit imports use its official API with a personal API key. In BookOrbit,
open Settings → API keys and create a key (read access is enough; Tsundo never
writes to BookOrbit). In Tsundo, enter the BookOrbit server URL and the key.
The server root works, and so does a pasted `/api/v1` or `/api/docs` URL.
Tsundo sends the key as `Authorization: Bearer bok_…`. Use the address the
server actually answers on: Tsundo never follows redirects, so an `http://`
URL for an HTTPS server fails with a message naming the right address.

Each run reads:

- `GET /api/v1/auth/me` to check the key. The username is shown in Settings
  as “Connected as …”.
- `POST /api/v1/books/query`, 200 books per page, for each book's reading
  status, percent progress (ebooks and audiobooks), and 1–5 personal rating.
  Unread books import as backlogged.
- `GET /api/v1/reading-history` for finish days. Every completed or skimmed
  read becomes a completion date, so rereads add one date each. Reads without
  any reading session were marked read by hand, often in bulk when a library
  was set up, so they import as read without a date. An abandoned past
  attempt does not change a book's status, which always comes from the book
  itself.
- `GET /api/v1/books/{id}/sessions`, once per finish day of each imported
  book, for the time of the finish: the end of the session that reached 100%,
  or of that day's last session for a book marked read earlier. A read with no
  session ending on its finish day (closed or redated by hand) keeps the bare
  day. Days are compared in the BookOrbit account's time zone, UTC if unset.
- `GET /api/v1/books/{id}`, only for a book with no saved Goodreads match, for
  BookOrbit's Goodreads ID and ISBN.

The book list carries no Goodreads IDs. Tsundo matches each book once and
saves the result, in this order:

1. A book already in your library with the same title and author.
2. BookOrbit's own Goodreads ID. If that exact edition is already in your
   library it is kept. Otherwise it is mapped to the Goodreads work's best
   edition, the one a manual Tsundo search would add, since BookOrbit
   usually stores the edition that matches the book file's ISBN. An ID
   Goodreads no longer knows falls through to the next step.
3. A Goodreads search for the title and first author, accepting only a result
   whose title and an author match. Summaries and box sets are rejected, and a
   subtitle or Goodreads series suffix on one side is ignored.
4. The ISBN from BookOrbit, if the result agrees with the title or an author.

Title search comes before ISBN because it finds the edition a manual Tsundo
search would add; an ISBN can name a translated edition. Books without a match
are searched again after seven days, or sooner if their title or authors
change in BookOrbit. Goodreads requests share the server's one-per-second
throttle, so the first import of a large library takes several minutes. After
three consecutive Goodreads failures, a run imports only books it already
matched and retries the rest next time.

Review matches under BookOrbit → Book matches in Settings. Choose a different
Goodreads book, ignore a book that is not on Goodreads, or return a book to
automatic matching. Changes apply on the next import. A book already imported
under an earlier match stays in your library; remove it there if it was wrong.
Disconnecting BookOrbit also forgets its matches.

BookOrbit progress moves Tsundo books forward as described under “What to
import”: a wishlisted or backlogged book becomes reading or read, and a
reading or paused book becomes read. Dropped and read books are never changed,
and percent progress only increases. Completion dates are merged with the ones
already in Tsundo: a finish time replaces a matching bare day from an earlier
import or a manual log, and a time within 24 hours of one already on the book
counts as the same finish and is left out.

Earlier versions connected with a web bearer token, then with KOReader sync
credentials. Upgrading clears the old credential and pauses the schedule until
you enter an API key. Saved book matches carry over, and books that had no
match are retried on the next run.

### Steam

Enter a SteamID64 (seventeen digits) and a Steam Web API key. The profile and
game details must be public. IGDB credentials must also be configured in the
Tsundo server environment.

Owned games map by exact Steam app ID through IGDB's `external_games` endpoint.
There is no fuzzy title match. Unmatched apps, including some tools and DLC,
are skipped and counted. Never-played games import as backlogged; recent play
imports as active; older play imports as paused. Playtime converts from minutes
to hours. Playtime never implies a completed game. With status changes on, a
backlogged game moves to playing once Steam reports play.

### Implementation references

The source adapters were checked against
[Yamtrack's Trakt adapter](https://github.com/FuzzyGrim/Yamtrack/blob/dev/src/integrations/imports/trakt.py),
[its Steam adapter](https://github.com/FuzzyGrim/Yamtrack/blob/dev/src/integrations/imports/steam.py),
and BookOrbit's API. BookOrbit's OpenAPI document (`/api/docs-json`) lists
routes but no request or response schemas, so the request shapes (for example
the book query's `pagination` body, which ignores top-level `page` and `size`)
were taken from a live BookOrbit v3.9.0 server. The tests use fixtures shaped
like its responses. The BookOrbit adapter was also run against a live BookOrbit
library; Trakt and Steam live imports were not exercised.

## Where to watch

Movie and TV detail pages show where to stream, rent or buy the title, one
card per provider, from `GET /api/{movies,tv}/by-id/:id/watch?region=`. The
client sends the first region its browser locales name (`en-GB` gives `GB`);
when none does (`en`), the server uses its own locale's region (`LANG` or
`LC_ALL`, read through ICU), then `US`.

The data is JustWatch's, from one of two sources:

- **JustWatch's GraphQL API** (`server/src/justwatch/`), the unofficial
  endpoint its website uses. It gives prices and a link to the title on each
  provider. JustWatch allows it only for non-commercial use at a polite rate
  and may change or block it at any time. Tsundo matches the title by TMDB id
  from a name search, then remembers JustWatch's id for the title, so later
  refreshes and other regions cost one request. Calls are at least a second
  apart. An HTTP error or network failure skips JustWatch for ten minutes.
  Show prices are left out: JustWatch aggregates seasons without saying how
  many a price covers.
- **TMDB's watch providers**, which TMDB licenses from JustWatch, are the
  fallback when JustWatch fails or doesn't list the title. They have no
  prices or per-provider links, so every card opens TMDB's watch page.

Either way the rail credits JustWatch, which TMDB requires. Results are cached
per title and region in `watch_availability` for a day (an hour when JustWatch
failed and the TMDB fallback was stored) and served stale-while-revalidate,
like the rest of the metadata, so JustWatch sees at most about one request per
title and region a day.

## Recommendations

Recommendations picks from your queued and paused titles using local card
metadata. Ratings of four stars or higher contribute genre, author, director,
and developer preferences. Each match identifies the title behind its reason.
Future releases are excluded, and titles with no preference evidence receive
simple backlog/resume suggestions. Media filters and Start/Resume actions work
offline. It does not discover titles outside your collection or contact an AI
service. Metadata warming is limited to twenty-four card lookups per refresh.
