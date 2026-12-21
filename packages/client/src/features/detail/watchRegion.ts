import { localeRegion, type WatchOffer } from "@tsundo/shared";

/**
 * The viewer's region for "where to watch": the first browser locale that
 * names one ("en-GB" → "GB"). Null when none does ("en"), so the server
 * falls back to its own locale.
 */
export function browserRegion(
  locales: readonly string[] = [
    ...navigator.languages,
    Intl.DateTimeFormat().resolvedOptions().locale,
  ],
): string | null {
  for (const locale of locales) {
    const region = localeRegion(locale);
    if (region) return region;
  }
  return null;
}

const KIND_LABELS: Record<WatchOffer["kind"], string> = {
  stream: "Stream",
  free: "Free",
  ads: "With ads",
  rent: "Rent",
  buy: "Buy",
};

/** "Stream", "Rent $3.99": the price in the viewer's own number format. */
export function offerLabel(offer: WatchOffer, locale?: string): string {
  const label = KIND_LABELS[offer.kind];
  if (offer.price === null || !offer.currency) return label;
  try {
    const price = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: offer.currency,
    }).format(offer.price);
    return `${label} ${price}`;
  } catch {
    return label;
  }
}
