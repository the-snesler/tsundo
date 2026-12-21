import type { WatchAvailability } from "@tsundo/shared";
import {
  fetchJustWatchTitle,
  justWatchAvailability,
  searchJustWatchTitle,
  type JustWatchTitle,
  type WatchTarget,
} from "../justwatch/client.js";
import { fetchTmdbWatch } from "../tmdb/client.js";

/** How long a fetched availability stays fresh. Offers and prices change
 *  more often than the rest of the catalog, so this is shorter than
 *  `METADATA_TTL_MS`, but still one JustWatch call per title a day at most. */
export const WATCH_TTL_MS = 24 * 60 * 60_000;
/** Fresh life of a TMDB fallback stored because JustWatch failed, so prices
 *  and links return soon after JustWatch does. */
export const WATCH_RETRY_MS = 60 * 60_000;

export interface WatchSources {
  justWatchById: (
    id: string,
    target: WatchTarget,
  ) => Promise<JustWatchTitle | null>;
  justWatchSearch: (
    name: string,
    target: WatchTarget,
  ) => Promise<JustWatchTitle | null>;
  tmdb: typeof fetchTmdbWatch;
}

const defaultSources: WatchSources = {
  justWatchById: fetchJustWatchTitle,
  justWatchSearch: searchJustWatchTitle,
  tmdb: fetchTmdbWatch,
};

/** What we already know about the title, to save upstream calls. */
export interface WatchHints {
  /** From any cached region of this title. */
  justWatchId: string | null;
  /** From the cached card, for the JustWatch title search. */
  name: string | null;
}

export interface WatchFetchResult {
  availability: WatchAvailability;
  justWatchId: string | null;
  ttlMs: number;
}

/**
 * Where to watch `target`: JustWatch's offers (prices, links) when it lists
 * the title, else TMDB's providers. JustWatch failing (blocked, down,
 * changed) also falls back to TMDB, with a short TTL. Null when TMDB has no
 * such title either; throws when TMDB fails too.
 */
export async function fetchWatchAvailability(
  target: WatchTarget,
  hints: WatchHints,
  sources: WatchSources = defaultSources,
): Promise<WatchFetchResult | null> {
  // TMDB is called at most once: for the name to search JustWatch with,
  // and as the fallback.
  let tmdb: ReturnType<WatchSources["tmdb"]> | undefined;
  const loadTmdb = () =>
    (tmdb ??= sources.tmdb(target.mediaType, target.tmdbId, target.region));

  let justWatchId = hints.justWatchId;
  let justWatchFailed = false;
  try {
    let title = justWatchId
      ? await sources.justWatchById(justWatchId, target)
      : null;
    // An id that no longer names the title is forgotten, matched or not.
    if (!title) justWatchId = null;
    if (!title) {
      // A TMDB failure here resurfaces from the fallback below.
      const name = hints.name || (await loadTmdb().catch(() => null))?.name;
      if (name) title = await sources.justWatchSearch(name, target);
    }
    if (title) {
      return {
        availability: justWatchAvailability(title, target.region),
        justWatchId: title.id,
        ttlMs: WATCH_TTL_MS,
      };
    }
  } catch (error) {
    justWatchFailed = true;
    console.warn(
      `[watch] JustWatch failed for ${target.mediaType}:${target.tmdbId} in ${target.region}, using TMDB:`,
      error instanceof Error ? error.message : error,
    );
  }

  const fallback = await loadTmdb();
  if (!fallback) return null;
  return {
    availability: fallback.availability,
    justWatchId,
    ttlMs: justWatchFailed ? WATCH_RETRY_MS : WATCH_TTL_MS,
  };
}
