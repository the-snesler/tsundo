/** Logbook entry shaping shared by the client's Logbook screen and the
 *  server's public logbook feed: raw log entries (one per completion or
 *  watched episode) → display entries with binge days collapsed. Pure and
 *  generic over the item, so neither side needs the other's document type. */

import type { MediaType } from "./types.js";

interface FeedItem {
  id: string;
}

export interface EpisodeRef {
  season: number;
  episode: number;
}

/** One logged event. `moment` is when it happened as stored (an instant or a
 *  bare day, see the shared `Moment`); `date` is its local day, which the
 *  feed groups and labels by. Entries carry no card metadata: cards are
 *  looked up per row, so a card cache update re-renders only the rows whose
 *  card changed instead of rebuilding (and re-rendering) the whole feed. */
export type LogEntry<TItem extends FeedItem> =
  | { kind: "completion"; date: string; moment: string; item: TItem }
  | ({
      kind: "episode";
      date: string;
      moment: string;
      item: TItem;
    } & EpisodeRef);

/** What a feed row shows: a completion as-is, or every episode of one show
 *  watched on one day collapsed together (a binge day after a Trakt import
 *  can be dozens of episodes). */
export type FeedEntry<TItem extends FeedItem> =
  | { kind: "completion"; date: string; moment: string; item: TItem }
  | {
      kind: "episodes";
      date: string;
      /** The latest watch in the group (the first one in feed order). */
      moment: string;
      item: TItem;
      /** Sorted by season, then episode. */
      episodes: EpisodeRef[];
      label: string;
    };

function episodeLabel({ season, episode }: EpisodeRef): string {
  return `S${season}E${episode}`;
}

/** `S1E3` for one episode, `S1E3–E7` for an unbroken run within a season,
 *  and a first–last range plus a count when there are gaps or the run
 *  crosses seasons (whether those are contiguous isn't knowable here). */
export function episodeRangeLabel(sorted: readonly EpisodeRef[]): string {
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (sorted.length === 1) return episodeLabel(first);
  const sameSeason = first.season === last.season;
  const range = `${episodeLabel(first)}–${
    sameSeason ? `E${last.episode}` : episodeLabel(last)
  }`;
  const unbroken =
    sameSeason && last.episode - first.episode + 1 === sorted.length;
  return unbroken ? range : `${range} · ${sorted.length} eps`;
}

function compareEpisodes(a: EpisodeRef, b: EpisodeRef): number {
  return a.season - b.season || a.episode - b.episode;
}

/** Collapses each show's episodes within a single day into one entry, placed
 *  where that show's first episode of the day was. Expects `entries` sorted
 *  newest first, so each day's entries are adjacent. */
export function groupEpisodes<TItem extends FeedItem>(
  entries: readonly LogEntry<TItem>[],
): FeedEntry<TItem>[] {
  type Group = Extract<FeedEntry<TItem>, { kind: "episodes" }>;
  const out: FeedEntry<TItem>[] = [];
  let date: string | null = null;
  let groups = new Map<string, Group>();
  for (const entry of entries) {
    if (entry.date !== date) {
      date = entry.date;
      groups = new Map();
    }
    if (entry.kind === "completion") {
      out.push(entry);
      continue;
    }
    const ref = { season: entry.season, episode: entry.episode };
    const group = groups.get(entry.item.id);
    if (group) {
      group.episodes.push(ref);
    } else {
      const created: Group = {
        kind: "episodes",
        date: entry.date,
        moment: entry.moment,
        item: entry.item,
        episodes: [ref],
        label: "",
      };
      groups.set(entry.item.id, created);
      out.push(created);
    }
  }
  for (const entry of out) {
    if (entry.kind !== "episodes") continue;
    entry.episodes.sort(compareEpisodes);
    entry.label = episodeRangeLabel(entry.episodes);
  }
  return out;
}

/** One row of the public logbook feed (`GET /api/public/logbook/:token`).
 *  Deliberately small and stable: it is an embedding API, not a sync format. */
export interface PublicLogbookEntry {
  /** Stable per row, for list keys. */
  id: string;
  kind: "completion" | "episodes";
  mediaType: MediaType;
  title: string;
  /** The day it happened, in the requested `tz` (UTC by default). */
  date: string;
  /** The UTC instant when the time is known, else null (only the day is). */
  at: string | null;
  /** Absolute upstream CDN URL (IGDB, TMDB or Goodreads), or null. */
  coverUrl: string | null;
  /** The title's page on IGDB, TMDB or Goodreads. Null for a game whose
   *  IGDB slug isn't cached yet. */
  url: string | null;
  /** Half-stars, 0.5–5, or null when unrated. */
  rating: number | null;
  /** Episode entries only: e.g. "S1E3–E7". */
  episodes?: string;
  /** Episode entries only: how many episodes the row covers. */
  episodeCount?: number;
}

export interface PublicLogbookResponse {
  entries: PublicLogbookEntry[];
}

/** How many entries a profile shows, newest first. */
export const PROFILE_ENTRY_LIMIT = 200;

/** `GET /api/public/profile/:username`, for a user whose profile is public. */
export interface PublicProfileResponse {
  /** As its owner spells it, whatever the case it was asked for in. */
  username: string;
  entries: PublicLogbookEntry[];
}

/** HTTP-only, like the calendar subscription: the token is never synced. */
export interface LogbookFeedSettings {
  enabled: boolean;
  createdAt: number | null;
  /** Whether `/u/<username>` shows the logbook. Never true without a feed. */
  profileEnabled: boolean;
}

export interface CreatedLogbookFeed extends LogbookFeedSettings {
  /** Revealed once on creation/rotation. */
  path: string;
}
