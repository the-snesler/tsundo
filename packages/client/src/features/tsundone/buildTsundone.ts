import type { LibraryItem, MediaType, TvRuntimes } from "@tsundo/shared";
import {
  compareMoments,
  isInstant,
  momentDay,
  STATUS_META_GROUP,
} from "@tsundo/shared";
import { itemReleaseDate, releaseState } from "../media/release";
import { cardName, type CardMeta } from "../media/useLibraryData";
import { buildClock, clockMoments, type Clock } from "./clock";
import { MIN_FINISHES } from "./edition";
import { buildPersona, type Persona } from "./persona";
import { buildTimeSpent, type TimeSpent } from "./timeSpent";

/** Stacking and legend order. The chart palette is validated for this order. */
export const MEDIA_ORDER = [
  "movie",
  "book",
  "tv",
  "game",
] as const satisfies readonly MediaType[];

/** One completion in the edition's year. A title finished twice counts twice. */
export interface Finish<TItem extends LibraryItem = LibraryItem> {
  key: string;
  item: TItem;
  name: string;
  /** Local ISO day. */
  day: string;
}

export type OddFact<TItem extends LibraryItem = LibraryItem> =
  | { kind: "namesakes"; phrase: string; items: TItem[] }
  | {
      kind: "binge" | "paperwork";
      item: TItem;
      name: string;
      day: string;
      episodes: number;
      /** First to last episode finished that day. */
      minutes: number;
    }
  | { kind: "oldest"; item: TItem; name: string; age: number }
  | { kind: "quickest"; item: TItem; name: string; days: number };

export type Slide<TItem extends LibraryItem = LibraryItem> =
  | {
      kind: "opening";
      finishes: Finish<TItem>[];
      byMedia: Record<MediaType, number>;
      /** Days left in the year, or null once it is over. */
      daysLeft: number | null;
      /** Finished titles without a rating, latest first. */
      unrated: TItem[];
    }
  | {
      kind: "months";
      /** January to December. */
      months: Finish<TItem>[][];
      /** The fullest month, or every month tied for it. */
      busiest: number[];
      /** Months that are over and have no finishes. */
      empty: number[];
    }
  | { kind: "hours"; clock: Clock }
  | { kind: "spent"; spent: TimeSpent<TItem> }
  | { kind: "odd"; facts: OddFact<TItem>[] }
  | {
      kind: "top";
      picks: { item: TItem; name: string; rating: number }[];
      /** Titles sharing the top rating, which can be more than are shown. */
      tied: number;
      rated: number;
      titles: number;
    }
  | { kind: "persona"; persona: Persona }
  | {
      kind: "tsundont";
      finished: Finish<TItem>[];
      waiting: TItem[];
      /** The year the pile runs out at this edition's pace. */
      clearYear: number;
    }
  | {
      kind: "share";
      finishes: Finish<TItem>[];
      byMedia: Record<MediaType, number>;
      favourites: string[];
      waiting: number;
    };

/** Less time than this isn't worth a slide. */
const MIN_HOURS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/** Everything a Tsundone edition shows, in order. Slides without enough data
 *  are left out, and a year with too few finishes has none. Runs in the
 *  viewer's time zone, like every other local-day derivation. */
export function buildTsundone<TItem extends LibraryItem>(
  items: readonly TItem[],
  cards: ReadonlyMap<string, CardMeta>,
  year: number,
  today: string,
  runtimes: TvRuntimes = {},
): Slide<TItem>[] {
  const prefix = `${year}-`;
  const nameOf = (item: TItem) => cardName(item, cards.get(item.id));

  const finishes = items
    .flatMap((item) =>
      item.completions.map((moment, index) => ({
        key: `${item.id}#${index}`,
        item,
        name: nameOf(item),
        day: momentDay(moment),
        moment,
      })),
    )
    .filter((finish) => finish.day.startsWith(prefix))
    .sort(
      (a, b) =>
        compareMoments(a.moment, b.moment) || a.key.localeCompare(b.key),
    );
  if (finishes.length < MIN_FINISHES) return [];

  const byMedia: Record<MediaType, number> = {
    movie: 0,
    book: 0,
    tv: 0,
    game: 0,
  };
  for (const finish of finishes) byMedia[finish.item.mediaType] += 1;
  const titles = [...new Set(finishes.map((finish) => finish.item))];
  const current = today.startsWith(prefix);

  const slides: Slide<TItem>[] = [
    {
      kind: "opening",
      finishes,
      byMedia,
      daysLeft: current ? dayNumber(`${year}-12-31`) - dayNumber(today) : null,
      unrated: titles.filter((item) => item.rating == null).reverse(),
    },
    monthsSlide(finishes, current ? Number(today.slice(5, 7)) - 1 : 12),
  ];

  const moments = clockMoments(items, year);
  const clock = buildClock(moments);
  if (clock) slides.push({ kind: "hours", clock });
  const spent = buildTimeSpent(items, cards, year, runtimes, moments);
  if (spent.total >= MIN_HOURS) slides.push({ kind: "spent", spent });

  const facts = oddFacts(items, finishes, titles, cards, prefix, nameOf);
  if (facts.length > 0) slides.push({ kind: "odd", facts });

  const rated = titles.flatMap((item) =>
    item.rating == null
      ? []
      : [{ item, name: nameOf(item), rating: item.rating }],
  );
  const picks = topPicks(rated);
  if (picks.length > 0)
    slides.push({
      kind: "top",
      picks,
      tied: rated.filter((pick) => pick.rating === picks[0].rating).length,
      rated: rated.length,
      titles: titles.length,
    });

  const bingeSize = facts.reduce(
    (size, fact) => (fact.kind === "binge" ? fact.episodes : size),
    0,
  );
  slides.push({
    kind: "persona",
    persona: buildPersona(finishes, cards, clock, bingeSize),
  });

  const waiting = items.filter(
    (item) =>
      STATUS_META_GROUP[item.status] === "planned" &&
      releaseState(item, cards.get(item.id), today).kind === "released",
  );
  if (waiting.length > 0) {
    const daysElapsed = current
      ? dayNumber(today) - dayNumber(`${year}-01-01`) + 1
      : 365;
    const daysToClear = (waiting.length / finishes.length) * daysElapsed;
    slides.push({
      kind: "tsundont",
      finished: finishes,
      waiting,
      clearYear: Math.floor(
        Number(today.slice(0, 4)) +
          (Number(today.slice(5, 7)) - 1) / 12 +
          daysToClear / 365.25,
      ),
    });
  }

  slides.push({
    kind: "share",
    finishes,
    byMedia,
    favourites: picks.map((pick) => pick.name),
    waiting: waiting.length,
  });
  return slides;
}

function monthsSlide<TItem extends LibraryItem>(
  finishes: Finish<TItem>[],
  monthsOver: number,
): Slide<TItem> {
  const months: Finish<TItem>[][] = Array.from({ length: 12 }, () => []);
  for (const finish of finishes)
    months[Number(finish.day.slice(5, 7)) - 1].push(finish);
  for (const month of months)
    month.sort(
      (a, b) =>
        MEDIA_ORDER.indexOf(a.item.mediaType) -
        MEDIA_ORDER.indexOf(b.item.mediaType),
    );
  const counts = months.map((month) => month.length);
  const most = Math.max(...counts);
  return {
    kind: "months",
    months,
    busiest: counts.flatMap((count, index) => (count === most ? [index] : [])),
    empty: counts.flatMap((count, index) =>
      count === 0 && index < monthsOver ? [index] : [],
    ),
  };
}

const MIN_PICKS = 3;
const MAX_PICKS = 10;

/** Everything sharing the year's top rating, or, when that is only a title or
 *  two, the best of what was rated 4 and up. */
function topPicks<T extends { rating: number }>(rated: readonly T[]): T[] {
  const good = rated
    .filter((pick) => pick.rating >= 4)
    .sort((a, b) => b.rating - a.rating);
  if (good.length < MIN_PICKS) return [];
  const best = good.filter((pick) => pick.rating === good[0].rating);
  return best.length >= MIN_PICKS ? best.slice(0, MAX_PICKS) : good.slice(0, 6);
}

const MIN_NAMESAKES = 3;
const MIN_BINGE = 6;
/** Episodes ticked off faster than this were being caught up on, not watched. */
const PAPERWORK_MINUTES_EACH = 3;
/** Slow enough that even short episodes were plausibly watched. */
const WATCHED_MINUTES_EACH = 10;
const MIN_AGE_YEARS = 40;
const MAX_QUICK_DAYS = 3;

/** Strange but true, strangest first. */
function oddFacts<TItem extends LibraryItem>(
  items: readonly TItem[],
  finishes: readonly Finish<TItem>[],
  titles: readonly TItem[],
  cards: ReadonlyMap<string, CardMeta>,
  prefix: string,
  nameOf: (item: TItem) => string,
): OddFact<TItem>[] {
  const facts: OddFact<TItem>[] = [];

  const shared = sharedOpening(titles.map(nameOf));
  if (shared)
    facts.push({
      kind: "namesakes",
      phrase: shared.phrase,
      items: shared.indexes.map((index) => titles[index]),
    });

  const days = items.flatMap((item) =>
    episodeDays(item, prefix).map((day) => ({
      item,
      name: nameOf(item),
      ...day,
    })),
  );
  const pace = (day: { minutes: number; episodes: number }) =>
    day.minutes / (day.episodes - 1);
  const biggest = (kept: typeof days) =>
    kept.sort((a, b) => b.episodes - a.episodes)[0];
  const binge = biggest(days.filter((d) => pace(d) >= WATCHED_MINUTES_EACH));
  const paperwork = biggest(
    days.filter((d) => pace(d) <= PAPERWORK_MINUTES_EACH),
  );
  if (binge) facts.push({ kind: "binge", ...binge });
  if (paperwork) facts.push({ kind: "paperwork", ...paperwork });

  let oldest: Extract<OddFact<TItem>, { kind: "oldest" }> | null = null;
  let quickest: Extract<OddFact<TItem>, { kind: "quickest" }> | null = null;
  for (const { item, name, day } of finishes) {
    const released = itemReleaseDate(item, cards.get(item.id));
    if (!released) continue;
    const age = Number(day.slice(0, 4)) - Number(released.slice(0, 4));
    if (age >= MIN_AGE_YEARS && age > (oldest?.age ?? 0))
      oldest = { kind: "oldest", item, name, age };
    // Same-day finishes are skipped: a completion can be logged as "on its
    // release date", which says nothing about when it was finished.
    const wait = dayNumber(day) - dayNumber(released);
    if (
      wait >= 1 &&
      wait <= MAX_QUICK_DAYS &&
      wait < (quickest?.days ?? Infinity)
    )
      quickest = { kind: "quickest", item, name, days: wait };
  }
  if (oldest) facts.push(oldest);
  if (quickest) facts.push(quickest);
  return facts;
}

/** A show's days with enough timed episodes to be a binge, or to look like
 *  one. Episodes known only by day can't be told apart, so they are ignored. */
function episodeDays(item: LibraryItem, prefix: string) {
  const byDay = new Map<string, number[]>();
  for (const moment of Object.values(item.watchedEpisodes)) {
    if (!moment || !isInstant(moment)) continue;
    const day = momentDay(moment);
    if (!day.startsWith(prefix)) continue;
    const times = byDay.get(day) ?? [];
    times.push(Date.parse(moment));
    byDay.set(day, times);
  }
  return [...byDay]
    .filter(([, times]) => times.length >= MIN_BINGE)
    .map(([day, times]) => ({
      day,
      episodes: times.length,
      minutes: Math.round((Math.max(...times) - Math.min(...times)) / 60_000),
    }));
}

const ARTICLES = new Set(["the", "a", "an"]);
/** Openings too ordinary for a coincidence to be funny. */
const DULL_OPENINGS = new Set(
  "all and big black dark dead final first for good great how in last life little lost my new night no of old on one our red star super this to what when who with world you your".split(
    " ",
  ),
);

/** The words most titles open with, e.g. five that start "Avatar", as the
 *  longest wording they all share. Null below {@link MIN_NAMESAKES}. */
export function sharedOpening(
  names: readonly string[],
): { phrase: string; indexes: number[] } | null {
  const groups = new Map<
    string,
    { phrase: string; words: number; indexes: number[] }
  >();
  names.forEach((name, index) => {
    const words = name.split(/\s+/).filter(Boolean);
    const start = ARTICLES.has(words[0]?.toLowerCase() ?? "") ? 1 : 0;
    for (let end = start + 1; end <= words.length; end++) {
      const phrase = words
        .slice(0, end)
        .join(" ")
        .replace(/[^\p{L}\p{N}]+$/u, "");
      const key = words
        .slice(start, end)
        .join(" ")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+$/u, "");
      const last = words[end - 1].toLowerCase();
      // "The Legend of" is the start of a phrase, not one worth quoting.
      if (!key || DULL_OPENINGS.has(last) || ARTICLES.has(last)) continue;
      const group = groups.get(key) ?? {
        phrase,
        words: end - start,
        indexes: [],
      };
      if (group.indexes.at(-1) !== index) group.indexes.push(index);
      groups.set(key, group);
    }
  });
  const best = [...groups.values()]
    .filter((group) => group.indexes.length >= MIN_NAMESAKES)
    .sort(
      (a, b) => b.indexes.length - a.indexes.length || b.words - a.words,
    )[0];
  return best ? { phrase: best.phrase, indexes: best.indexes } : null;
}
