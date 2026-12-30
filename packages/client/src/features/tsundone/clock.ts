import type { LibraryItem, MediaType } from "@tsundo/shared";
import { isInstant } from "@tsundo/shared";
import { progressLines } from "../detail/activityProgress";

/** Something logged at a known time. */
export interface ClockMoment {
  item: LibraryItem;
  at: number;
  kind: "finish" | "episode" | "progress";
  /** Hours added, for progress logged in hours. */
  hours: number;
}

const MINUTE = 60_000;
/** Entries this close together were ticked off in one go. */
const BULK_GAP = 3 * MINUTE;
/** This many of one show's episodes in one go is catching up, not watching. */
const BULK_EPISODES = 3;
/** The same across titles, which is mostly a CSV import. */
const BULK_ENTRIES = 5;
/** Logging the final total right after finishing is one event, not two. */
const SAME_SITTING = 60 * MINUTE;

/** `entries` without its runs of `size` or more in quick succession. */
export function withoutBulk<T extends { at: number }>(
  entries: readonly T[],
  size: number,
): T[] {
  const sorted = [...entries].sort((a, b) => a.at - b.at);
  const kept: T[] = [];
  let run: T[] = [];
  for (const entry of sorted) {
    const last = run.at(-1);
    if (last && entry.at - last.at > BULK_GAP) {
      if (run.length < size) kept.push(...run);
      run = [];
    }
    run.push(entry);
  }
  if (run.length < size) kept.push(...run);
  return kept;
}

/** Episode keys ticked off too fast to have been watched just then. */
export function bulkEpisodeKeys(item: LibraryItem): Set<string> {
  const timed = Object.entries(item.watchedEpisodes).flatMap(([key, moment]) =>
    moment && isInstant(moment) ? [{ key, at: Date.parse(moment) }] : [],
  );
  const kept = new Set(
    withoutBulk(timed, BULK_EPISODES).map((entry) => entry.key),
  );
  return new Set(
    timed.filter((entry) => !kept.has(entry.key)).map((entry) => entry.key),
  );
}

/** Every finish, episode, and game or book progress update of `year` whose
 *  clock time is the owner's own. Server-side writers (imports, the TV
 *  progress pass) stamp activity with when they ran, and give it ids like
 *  `import:1798081221019:2`, which the client's random ids never look like. */
export function clockMoments(
  items: readonly LibraryItem[],
  year: number,
): ClockMoment[] {
  const inYear = (at: number) => new Date(at).getFullYear() === year;
  const entries: ClockMoment[] = [];
  const episodes: ClockMoment[] = [];

  for (const item of items) {
    // A show is finished by its last episode, which is counted already.
    const finishes =
      item.mediaType === "tv"
        ? []
        : item.completions.filter(isInstant).map(Date.parse).filter(inYear);
    for (const at of finishes)
      entries.push({ item, at, kind: "finish", hours: 0 });

    if (item.mediaType === "tv") {
      const bulk = bulkEpisodeKeys(item);
      for (const [key, moment] of Object.entries(item.watchedEpisodes)) {
        if (!moment || !isInstant(moment) || bulk.has(key)) continue;
        const at = Date.parse(moment);
        if (inYear(at)) episodes.push({ item, at, kind: "episode", hours: 0 });
      }
    }

    if (item.mediaType === "game" || item.mediaType === "book") {
      const lines = progressLines(item.activity, item.progressFormat);
      for (const { id, at } of item.activity) {
        const line = lines.get(id);
        if (line?.kind !== "logged" || line.amount <= 0) continue;
        if (id.includes(":") || !inYear(at)) continue;
        entries.push({
          item,
          at,
          kind: "progress",
          hours: line.format === "hours" ? line.amount : 0,
        });
      }
    }
  }
  return [...withoutBulk(entries, BULK_ENTRIES), ...episodes];
}

export interface Clock {
  /** Per hour of the day, how many moments each medium has. */
  hours: Record<MediaType, number>[];
  totals: number[];
  total: number;
  peak: number;
  /** The longest stretch of hours with next to nothing, end exclusive. */
  quiet: { from: number; to: number } | null;
  /** Monday to Sunday, each by hour. */
  weekdays: number[][];
  progressUpdates: number;
}

/** Fewest moments that make a pattern rather than a coincidence. */
const MIN_MOMENTS = 24;
const MIN_QUIET_HOURS = 4;
const QUIET_SHARE = 0.015;

export function buildClock(moments: readonly ClockMoment[]): Clock | null {
  const counted = moments.filter(
    ({ item, at, kind }) =>
      kind !== "progress" ||
      !moments.some(
        (other) =>
          other.kind === "finish" &&
          other.item === item &&
          Math.abs(other.at - at) < SAME_SITTING,
      ),
  );
  if (counted.length < MIN_MOMENTS) return null;

  const hours = Array.from({ length: 24 }, () => ({
    movie: 0,
    book: 0,
    tv: 0,
    game: 0,
  }));
  const totals = Array<number>(24).fill(0);
  const weekdays = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const { item, at } of counted) {
    const date = new Date(at);
    const hour = date.getHours();
    hours[hour][item.mediaType] += 1;
    totals[hour] += 1;
    weekdays[(date.getDay() + 6) % 7][hour] += 1;
  }
  return {
    hours,
    totals,
    total: counted.length,
    peak: totals.indexOf(Math.max(...totals)),
    quiet: quietHours(totals, counted.length * QUIET_SHARE),
    weekdays,
    progressUpdates: counted.filter((moment) => moment.kind === "progress")
      .length,
  };
}

function quietHours(totals: readonly number[], limit: number): Clock["quiet"] {
  let best = { from: 0, length: 0 };
  for (let from = 0; from < 24; from++) {
    let length = 0;
    while (length < 24 && totals[(from + length) % 24] <= limit) length++;
    if (length > best.length) best = { from, length };
  }
  return best.length >= MIN_QUIET_HOURS
    ? { from: best.from, to: (best.from + best.length) % 24 }
    : null;
}
