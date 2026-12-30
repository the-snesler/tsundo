import type { LibraryItem, TvRuntimes } from "@tsundo/shared";
import { momentDay } from "@tsundo/shared";
import type { BookCardDoc } from "../../db/bookCards";
import type { GameCardDoc } from "../../db/gameCards";
import type { MovieCardDoc } from "../../db/movieCards";
import type { CardMeta } from "../media/useLibraryData";
import { bulkEpisodeKeys, type ClockMoment } from "./clock";

export interface TimeSpent<TItem extends LibraryItem = LibraryItem> {
  /** Hours from runtimes and from what was logged. */
  hours: { movie: number; tv: number; game: number };
  total: number;
  /** Games finished with no hours logged, at IGDB's average for each. */
  guessed: { games: number; hours: number };
  /** Pages in the books finished. Reading speed is anyone's guess. */
  pages: number;
  /** The single title that took the most of it. */
  biggest: { item: TItem; hours: number } | null;
}

/** An episode whose length TMDB doesn't know, or that isn't loaded yet. */
const TYPICAL_EPISODE_MINUTES = 24;

export function buildTimeSpent<TItem extends LibraryItem>(
  items: readonly TItem[],
  cards: ReadonlyMap<string, CardMeta>,
  year: number,
  runtimes: TvRuntimes,
  moments: readonly ClockMoment[],
): TimeSpent<TItem> {
  const inYear = (moment: string) => momentDay(moment).startsWith(`${year}-`);
  const hours = { movie: 0, tv: 0, game: 0 };
  const guessed = { games: 0, hours: 0 };
  let pages = 0;
  let biggest: TimeSpent<TItem>["biggest"] = null;

  for (const item of items) {
    const times = item.completions.filter(inYear).length;
    const card = cards.get(item.id);
    let spent = 0;
    switch (item.mediaType) {
      case "movie":
        spent = (times * ((card as MovieCardDoc)?.runtime ?? 0)) / 60;
        break;
      case "tv": {
        const bulk = bulkEpisodeKeys(item);
        for (const [key, moment] of Object.entries(item.watchedEpisodes))
          if (moment && inYear(moment) && !bulk.has(key))
            spent +=
              (runtimes[item.sourceId]?.[key] ?? TYPICAL_EPISODE_MINUTES) / 60;
        break;
      }
      case "book":
        pages += times * ((card as BookCardDoc)?.pageCount ?? 0);
        break;
      case "game": {
        const total =
          item.progressFormat === "hours" ? (item.progressValue ?? 0) : 0;
        if (times === 0) {
          // Not finished: only the hours known to be this year's.
          for (const moment of moments)
            if (moment.item === item) spent += moment.hours;
        } else if (total > 0) {
          spent = total;
        } else {
          const average = (card as GameCardDoc)?.timeToBeat?.normally;
          if (average) {
            guessed.games += 1;
            guessed.hours += average / 3600;
          }
        }
        break;
      }
    }
    if (item.mediaType !== "book") hours[item.mediaType] += spent;
    if (spent > (biggest?.hours ?? 0)) biggest = { item, hours: spent };
  }
  return {
    hours,
    total: hours.movie + hours.tv + hours.game,
    guessed,
    pages,
    biggest,
  };
}
