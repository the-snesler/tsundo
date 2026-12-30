import type { LibraryItem } from "@tsundo/shared";
import { momentDay } from "@tsundo/shared";

/** Fewest finishes a year needs before it gets an edition. */
export const MIN_FINISHES = 5;

/** The edition whose parcel sits on the Home shelf on `today` (a local ISO
 *  day): December 26 to January 31, else null. */
export function parcelYear(today: string): number | null {
  const year = Number(today.slice(0, 4));
  const monthDay = today.slice(5);
  if (monthDay >= "12-26") return year;
  if (monthDay <= "01-31") return year - 1;
  return null;
}

/** Years with enough finishes for an edition, newest first. 1970 is where
 *  imports file completions whose real date is unknown, so it never counts. */
export function editionYears(
  items: readonly Pick<LibraryItem, "completions">[],
): number[] {
  const counts = new Map<number, number>();
  for (const item of items)
    for (const moment of item.completions) {
      const year = Number(momentDay(moment).slice(0, 4));
      if (year > 1970) counts.set(year, (counts.get(year) ?? 0) + 1);
    }
  return [...counts]
    .filter(([, count]) => count >= MIN_FINISHES)
    .map(([year]) => year)
    .sort((a, b) => b - a);
}

/** The newest edition that is out: this year's only once its parcel is. */
export function latestEdition(
  items: readonly Pick<LibraryItem, "completions">[],
  today: string,
): number | null {
  const newest = parcelYear(today) ?? Number(today.slice(0, 4)) - 1;
  return editionYears(items).find((year) => year <= newest) ?? null;
}
