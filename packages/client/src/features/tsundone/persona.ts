import type { LibraryItem, MediaType } from "@tsundo/shared";
import { cardReleaseDate } from "../media/release";
import type { CardMeta } from "../media/useLibraryData";
import type { Clock } from "./clock";

export interface Persona {
  name: string;
  /** The evidence, as a sentence. */
  because: string;
  /** The next best fit, if anything else fits. */
  alsoName: string | null;
  /** Rows for the library card. */
  facts: { label: string; value: string }[];
}

interface Entry {
  item: LibraryItem;
  day: string;
}

const SPECIALISTS: Record<MediaType, string> = {
  movie: "The Projectionist",
  book: "The Bookworm",
  tv: "The Channel Surfer",
  game: "The Button Masher",
};
const MEDIA_LABELS: Record<MediaType, string> = {
  movie: "Movies",
  book: "Books",
  tv: "TV",
  game: "Games",
};
const WEEKDAYS =
  "Sundays Mondays Tuesdays Wednesdays Thursdays Fridays Saturdays".split(" ");

const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
const percent = (value: number) => `${Math.round(value * 100)}%`;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The habit this year shows most strongly. Each candidate scores how far it
 *  clears its own bar, so 1 is a fit and the highest wins. */
export function buildPersona(
  finishes: readonly Entry[],
  cards: ReadonlyMap<string, CardMeta>,
  clock: Clock | null,
  biggestBinge: number,
): Persona {
  const total = finishes.length;
  const counts: Record<MediaType, number> = {
    movie: 0,
    book: 0,
    tv: 0,
    game: 0,
  };
  for (const { item } of finishes) counts[item.mediaType] += 1;
  const ranked = (Object.keys(counts) as MediaType[]).sort(
    (a, b) => counts[b] - counts[a],
  );
  const favourite = ranked[0];
  const topShare = share(counts[favourite], total);

  const ages = finishes
    .flatMap(({ item, day }) => {
      const released = cardReleaseDate(cards.get(item.id));
      return released
        ? [(Date.parse(day) - Date.parse(released)) / DAY_MS / 365.25]
        : [];
    })
    .sort((a, b) => a - b);
  const fresh = share(ages.filter((age) => age < 0.25).length, ages.length);
  const vintage = share(ages.filter((age) => age >= 15).length, ages.length);

  const ratings = [...new Set(finishes.map(({ item }) => item))].flatMap(
    ({ rating }) => (rating == null ? [] : [rating]),
  );
  const average = share(
    ratings.reduce((sum, rating) => sum + rating, 0),
    ratings.length,
  );
  const enoughRatings = ratings.length >= 10;

  const games = finishes.filter(({ item }) => item.mediaType === "game");
  const perfected = games.filter(({ item }) => item.status === "completed");
  const late = clock
    ? share(
        clock.totals.reduce(
          (sum, count, hour) => (hour >= 22 || hour < 4 ? sum + count : sum),
          0,
        ),
        clock.total,
      )
    : 0;
  const early = clock
    ? share(
        clock.totals.slice(5, 11).reduce((sum, count) => sum + count, 0),
        clock.total,
      )
    : 0;
  const months = new Set(finishes.map(({ day }) => day.slice(0, 7))).size;

  const candidates = [
    {
      name: "The Night Owl",
      score: late / 0.35,
      because: `${percent(late)} of what you logged happened after 10 PM. The pile does not judge. The alarm clock might.`,
    },
    {
      name: "The Early Bird",
      score: early / 0.35,
      because: `${percent(early)} of what you logged was done before 11 AM. Suspicious.`,
    },
    {
      name: "The Opening Nighter",
      score: ages.length >= 10 ? fresh / 0.35 : 0,
      because: `${percent(fresh)} of what you finished was less than three months old. The pile had been waiting longer.`,
    },
    {
      name: "The Archaeologist",
      score: ages.length >= 10 ? vintage / 0.35 : 0,
      because: `${percent(vintage)} of what you finished was at least 15 years old. You dig carefully, and with love.`,
    },
    {
      name: "The Completionist",
      score:
        games.length >= 5 ? share(perfected.length, games.length) / 0.4 : 0,
      because: `${perfected.length} of your ${games.length} games went all the way to 100%. The credits are only a suggestion.`,
    },
    {
      name: "The Marathoner",
      score: biggestBinge / 14,
      because: `${biggestBinge} episodes in a single day. Hydration is also a hobby.`,
    },
    {
      name: SPECIALISTS[favourite],
      score: topShare / 0.65,
      because: `${percent(topShare)} of your year was ${MEDIA_LABELS[favourite] === "TV" ? "TV" : MEDIA_LABELS[favourite].toLowerCase()}. The other shelves send their regards.`,
    },
    {
      name: "The Omnivore",
      score: counts[ranked[3]] >= 3 ? 0.5 / topShare : 0,
      because: `Movies, books, TV and games, and none of them got more than ${percent(topShare)} of your year. A balanced diet, technically.`,
    },
    {
      name: "The Regular",
      score: months === 12 ? 1.05 : 0,
      because:
        "Something finished every single month. The shelf sets its watch by you.",
    },
    {
      name: "The Easy Crowd",
      score: enoughRatings ? average / 4.2 : 0,
      because: `An average of ${average.toFixed(1)} stars. You pick well, or you forgive quickly.`,
    },
    {
      name: "The Tough Crowd",
      score: enoughRatings ? 2.8 / average : 0,
      because: `An average of ${average.toFixed(1)} stars. The pile is nervous.`,
    },
  ]
    .filter((candidate) => candidate.score >= 1)
    .sort((a, b) => b.score - a.score);
  const best = candidates[0] ?? {
    name: "The Free Spirit",
    because: "No pattern whatsoever. We looked everywhere.",
  };

  const weekdays = Array<number>(7).fill(0);
  for (const { day } of finishes)
    weekdays[new Date(`${day}T00:00:00`).getDay()] += 1;
  const topDay = weekdays.indexOf(Math.max(...weekdays));
  const median = ages[Math.floor(ages.length / 2)];

  const facts = [
    {
      label: "Mostly borrows",
      value: `${MEDIA_LABELS[favourite]}, ${counts[favourite]} of ${total}`,
    },
    {
      label: "Returns things on",
      value: `${WEEKDAYS[topDay]}, ${weekdays[topDay]} times`,
    },
  ];
  if (ratings.length > 0)
    facts.push({
      label: "Average rating",
      value: `${average.toFixed(1)} stars, from ${ratings.length} rated`,
    });
  if (median !== undefined)
    facts.push({
      label: "Typical age of item",
      value:
        median < 1
          ? `${Math.max(1, Math.round(median * 12))} months`
          : `${Math.round(median)} ${Math.round(median) === 1 ? "year" : "years"}`,
    });
  return {
    name: best.name,
    because: best.because,
    alsoName: candidates[1]?.name ?? null,
    facts,
  };
}
