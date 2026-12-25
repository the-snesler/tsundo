#!/usr/bin/env node
/**
 * Bootstraps a freshly-cloned Tsundo instance for local dev: claims the
 * first account (so the app isn't stuck behind the setup wall) and adds a
 * handful of real games, movies, TV shows, and books to the library, so a
 * new worktree isn't a blank slate.
 *
 * Items are resolved through the server's own search routes (IGDB for games,
 * TMDB for movies/TV, Goodreads for books), so seeded items always have real
 * cover art and metadata rather than guessed-at ids. Requires
 * IGDB_CLIENT_ID/IGDB_CLIENT_SECRET and TMDB_TOKEN to be set (see root .env)
 * — a search miss is logged and skipped rather than failing the whole run.
 *
 * Safe to re-run: the password step logs in instead of erroring once setup
 * is done, and re-seeding the same library item ids is a no-op (the sync
 * push endpoint treats an existing id as a conflict and skips it rather than
 * overwriting).
 *
 * Usage:   node scripts/seed.mjs
 * Env:     TSUNDO_SERVER_URL  full override, default derived from SERVER_PORT
 *          SERVER_PORT         default 3001 (matches packages/server's own default;
 *                              set alongside CLIENT_PORT to run several dev
 *                              stacks — e.g. one per agent — in parallel)
 *          TSUNDO_USERNAME    default "owner" (matches the migration default)
 *          TSUNDO_PASSWORD    default "adminadmin" (the dev convention;
 *                              "admin" on stacks seeded before passwords
 *                              needed 8 characters)
 */

const SERVER_URL =
  process.env.TSUNDO_SERVER_URL ??
  `http://localhost:${process.env.SERVER_PORT ?? process.env.PORT ?? 3001}`;
const USERNAME = process.env.TSUNDO_USERNAME ?? "owner";
const PASSWORD = process.env.TSUNDO_PASSWORD ?? "adminadmin";

// mediaType+query: what to search for. status/progressFormat/progressValue:
// seeded library item state. excitement: planned-item level 1–4 (unset when
// omitted), so the "Up next" list has members. watchedEpisodes: TV-only
// episode key -> YYYY-MM-DD watch date. platforms/storefront: games only,
// owned IGDB platforms and PC store (drives the cover's case strip).
const SEEDS = [
  {
    mediaType: "game",
    query: "The Legend of Zelda: Breath of the Wild",
    status: "active",
    progressFormat: "hours",
    progressValue: 24,
  },
  {
    mediaType: "game",
    query: "Hollow Knight",
    status: "completed",
    progressFormat: "percent",
    progressValue: 100,
    platforms: ["PC (Microsoft Windows)"],
    storefront: "steam",
  },
  {
    mediaType: "game",
    query: "Elden Ring",
    status: "backlogged",
    progressFormat: "hours",
    progressValue: null,
    excitement: 4,
  },
  {
    mediaType: "game",
    query: "Stardew Valley",
    status: "wishlisted",
    progressFormat: "hours",
    progressValue: null,
    excitement: 3,
  },
  {
    mediaType: "game",
    query: "Celeste",
    status: "completed",
    progressFormat: "percent",
    progressValue: 100,
    platforms: ["PC (Microsoft Windows)"],
    storefront: "itch",
  },
  {
    mediaType: "game",
    query: "Splatoon Raiders",
    status: "active",
    progressFormat: "hours",
    progressValue: 12,
  },
  {
    mediaType: "game",
    query: "Super Mario Galaxy",
    status: "completed",
    progressFormat: "percent",
    progressValue: 100,
  },
  {
    mediaType: "game",
    query: "Super Mario Sunshine",
    status: "backlogged",
    progressFormat: "hours",
    progressValue: null,
    excitement: 1,
  },
  {
    mediaType: "game",
    query: "Super Mario 64",
    status: "completed",
    progressFormat: "percent",
    progressValue: 100,
  },
  {
    mediaType: "movie",
    query: "Dune",
    status: "finished",
    progressFormat: "percent",
    progressValue: null,
  },
  {
    mediaType: "movie",
    query: "Blade Runner 2049",
    status: "backlogged",
    progressFormat: "percent",
    progressValue: null,
    excitement: 3,
  },
  {
    mediaType: "tv",
    query: "Breaking Bad",
    status: "active",
    progressFormat: "percent",
    progressValue: null,
    watchedEpisodes: {
      s1e1: "2024-06-01",
      s1e2: "2024-06-02",
      s1e3: "2024-06-03",
      s1e4: "2024-06-04",
    },
  },
  {
    mediaType: "tv",
    query: "Severance",
    status: "backlogged",
    progressFormat: "percent",
    progressValue: null,
    excitement: 2,
  },
  {
    mediaType: "book",
    query: "Project Hail Mary",
    status: "active",
    progressFormat: "pages",
    progressValue: 210,
  },
  {
    mediaType: "book",
    query: "The Hobbit",
    status: "finished",
    progressFormat: "pages",
    progressValue: null,
  },
];

// Per-media search route and the id field its results carry.
const SEARCH_BY_MEDIA = {
  game: { path: "/api/games/search", idField: "igdbId" },
  movie: { path: "/api/movies/search", idField: "tmdbId" },
  tv: { path: "/api/tv/search", idField: "tmdbId" },
  book: { path: "/api/books/search", idField: "goodreadsId" },
};

async function main() {
  const { token, user } = await claimSession();

  const now = Date.now();
  let order = 0;
  // Step addedAt/updatedAt forward so seeded items don't all tie on the same
  // timestamp (the conflict handler and any future sort-by-added UI care).
  const at = () => now + order++ * 60_000;

  const items = [];
  for (const seed of SEEDS) {
    const match = await searchMatch(seed.mediaType, seed.query, token);
    if (match == null) {
      console.warn(
        `No ${seed.mediaType} match for "${seed.query}" — skipping.`,
      );
      continue;
    }
    const ts = at();
    items.push({
      id: `${seed.mediaType}:${match.sourceId}`,
      mediaType: seed.mediaType,
      sourceId: String(match.sourceId),
      title: match.title,
      status: seed.status,
      progressFormat: seed.progressFormat,
      progressValue: seed.progressValue,
      platforms: seed.platforms ?? [],
      storefront: seed.storefront ?? null,
      rating: null,
      excitement: seed.excitement ?? null,
      completions: [],
      notes: "",
      watchedEpisodes: seed.watchedEpisodes ?? {},
      activity: [],
      addedAt: ts,
      updatedAt: ts,
      _deleted: false,
    });
  }

  if (items.length === 0) {
    throw new Error(
      "No items resolved via search — check IGDB_CLIENT_ID/IGDB_CLIENT_SECRET and TMDB_TOKEN in .env.",
    );
  }

  const result = await push("library_items", items, token, user.id);
  console.log(
    `Library items: ${result.written} written, ${result.skipped} already present.`,
  );
  console.log(`Log in as ${USERNAME} with password: ${PASSWORD}`);
}

/** Claims the first account on first run, or logs in on subsequent runs. */
async function claimSession() {
  const status = await getJson("/api/auth/status");
  const path = status.setupRequired ? "/api/auth/setup" : "/api/auth/login";
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const hint = status.setupRequired
      ? `Setup failed (${res.status}): ${detail}`
      : `Login failed (${res.status}) — the credentials are not ${USERNAME}/${PASSWORD}. ` +
        `Set TSUNDO_USERNAME and TSUNDO_PASSWORD to match them, or wipe packages/server/data to start over. ${detail}`;
    throw new Error(hint);
  }
  return res.json();
}

/** Looks up the top search hit's source id via the server's own search routes. */
/** The first search result's id and name, or null when nothing matched. */
async function searchMatch(mediaType, query, token) {
  const { path, idField } = SEARCH_BY_MEDIA[mediaType];
  const res = await fetch(
    `${SERVER_URL}${path}?q=${encodeURIComponent(query)}`,
    {
      headers: { authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) return null;
  const results = await res.json();
  const first = results[0];
  if (first?.[idField] == null) return null;
  return { sourceId: first[idField], title: String(first.name ?? "").trim() };
}

/** Pushes docs through the same sync/push endpoint the client uses. */
async function push(collection, docs, token, userId) {
  const rows = docs.map((doc) => ({
    newDocumentState: doc,
    assumedMasterState: null,
  }));
  const res = await fetch(
    `${SERVER_URL}/api/sync/${collection}/push?user=${userId}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(rows),
    },
  );
  if (!res.ok) {
    throw new Error(
      `Push to ${collection} failed (${res.status}): ${await res.text()}`,
    );
  }
  // The endpoint returns the docs it *didn't* write (already-present conflicts).
  const conflicts = await res.json();
  return { written: docs.length - conflicts.length, skipped: conflicts.length };
}

async function getJson(path) {
  const res = await fetch(`${SERVER_URL}${path}`);
  if (!res.ok) throw new Error(`${path} failed (${res.status})`);
  return res.json();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  console.error(
    `\nIs the server running? Try \`pnpm dev\` first (expected at ${SERVER_URL}).`,
  );
  process.exitCode = 1;
});
