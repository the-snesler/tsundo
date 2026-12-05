import {
  compareMoments,
  groupEpisodes,
  type FeedEntry,
  type LogEntry,
} from "@tsundo/shared";

/** Logbook feed shaping for the windowed list. The entry types and the
 *  binge-day grouping live in `@tsundo/shared` (the public logbook feed uses
 *  them too); this adds the client-only, time-zone-aware ordering and month
 *  rows. */

export {
  episodeRangeLabel,
  groupEpisodes,
  type EpisodeRef,
  type FeedEntry,
  type LogEntry,
} from "@tsundo/shared";

interface FeedItem {
  id: string;
}

/** The feed flattened into month headers and entries, so the whole logbook
 *  is one windowed list. */
export type FeedRow<TItem extends FeedItem> =
  | { kind: "month"; key: string; month: string; first: boolean }
  | { kind: "entry"; key: string; entry: FeedEntry<TItem> };

/** Newest first: by local time when known; a day-only entry sorts after the
 *  timed ones of its day, since when that day it happened is unknown. */
export function compareLogEntries(
  a: { moment: string },
  b: { moment: string },
): number {
  return -compareMoments(a.moment, b.moment);
}

/** Groups binge days, then interleaves a header at each month boundary.
 *  Keys are stable across re-renders so the virtualizer keeps measurements. */
export function feedRows<TItem extends FeedItem>(
  entries: readonly LogEntry<TItem>[],
): FeedRow<TItem>[] {
  const rows: FeedRow<TItem>[] = [];
  let month: string | null = null;
  // A title can be completed more than once on the same day.
  const seen = new Map<string, number>();
  for (const entry of groupEpisodes(entries)) {
    const entryMonth = entry.date.slice(0, 7);
    if (entryMonth !== month) {
      rows.push({
        kind: "month",
        key: `month:${entryMonth}`,
        month: entryMonth,
        first: month === null,
      });
      month = entryMonth;
    }
    const base = `${entry.kind}:${entry.item.id}:${entry.date}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    rows.push({ kind: "entry", key: n ? `${base}:${n}` : base, entry });
  }
  return rows;
}
