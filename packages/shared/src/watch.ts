/**
 * HTTP-only types for "where to watch" (`GET /api/{movies,tv}/by-id/:id/watch`).
 * The data is JustWatch's either way: read from its GraphQL API when that
 * answers (prices, per-provider links), else from TMDB's watch providers,
 * which TMDB licenses from JustWatch (no prices or per-provider links).
 * Cached server-side per title and region; never synced.
 */

/** How a provider offers a title. TMDB and JustWatch both map onto these. */
export type WatchOfferKind = "stream" | "free" | "ads" | "rent" | "buy";

/** Display order, cheapest commitment first. */
export const WATCH_OFFER_KINDS: readonly WatchOfferKind[] = [
  "stream",
  "free",
  "ads",
  "rent",
  "buy",
];

export interface WatchOffer {
  kind: WatchOfferKind;
  /** Lowest price across qualities (SD/HD/4K), in `currency`. Null for
   *  subscriptions and free offers, for shows (JustWatch aggregates their
   *  seasons without saying how many a price covers), and from TMDB. */
  price: number | null;
  /** ISO 4217 code, e.g. "USD"; null whenever `price` is. */
  currency: string | null;
}

export interface WatchProvider {
  /** JustWatch package id. TMDB's provider ids are the same numbers. */
  id: number;
  name: string;
  /** Full URL of the provider's square app icon. */
  logoUrl: string | null;
  /** The title on the provider's own site; null from TMDB, whose data
   *  carries no per-provider links (fall back to the availability `link`). */
  url: string | null;
  /** One per kind, in {@link WATCH_OFFER_KINDS} order. Never empty. */
  offers: WatchOffer[];
}

export interface WatchAvailability {
  /** ISO 3166-1 alpha-2 region the offers are for, e.g. "US". */
  region: string;
  source: "justwatch" | "tmdb";
  /** The full listing: the JustWatch title page, or TMDB's watch page. */
  link: string | null;
  /** Ordered by each provider's first offer kind, then price. */
  providers: WatchProvider[];
}

let regionNames: Intl.DisplayNames | undefined;

/**
 * The upper-cased region when `value` is a known ISO 3166-1 alpha-2 code,
 * else null. Numeric UN M.49 areas ("419") and unknown codes ("XX", "ZZ")
 * are rejected, since neither source has offers for them.
 */
export function parseRegion(value: string | null | undefined): string | null {
  if (!value) return null;
  const region = value.toUpperCase();
  if (!/^[A-Z]{2}$/.test(region) || region === "ZZ") return null;
  regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
  // DisplayNames echoes codes it doesn't know.
  return regionNames.of(region) === region ? null : region;
}

/** The region of a BCP 47 locale ("en-GB" → "GB"), or null when it names
 *  none ("en") or is malformed. */
export function localeRegion(locale: string): string | null {
  try {
    return parseRegion(new Intl.Locale(locale).region);
  } catch {
    return null;
  }
}
