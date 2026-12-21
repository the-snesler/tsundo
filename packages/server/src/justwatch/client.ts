import type { WatchAvailability, WatchOfferKind } from "@tsundo/shared";
import { groupWatchOffers, type WatchEntry } from "../watch/offers.js";

/**
 * JustWatch's GraphQL API, the one its own website uses. It is unofficial:
 * JustWatch allows only non-commercial use, at a polite rate, and may
 * change or block it at any time. So every call is spaced out, results are
 * cached by the watch routes, and any failure falls back to TMDB's watch
 * providers (licensed JustWatch data, minus prices and per-provider links).
 */
const JUSTWATCH_GRAPHQL_URL = "https://apis.justwatch.com/graphql";
const JUSTWATCH_IMAGE_BASE = "https://images.justwatch.com";
const JUSTWATCH_SITE = "https://www.justwatch.com";

/** At most one request a second, queued. */
const MIN_REQUEST_INTERVAL_MS = 1000;
const REQUEST_TIMEOUT_MS = 10_000;
/** After an HTTP error or network failure, skip JustWatch this long. */
export const JUSTWATCH_COOLDOWN_MS = 10 * 60_000;
/** Titles are in English. Offers depend only on the country. */
const LANGUAGE = "en";
/** The title search keeps this many results to match the TMDB id against. */
const SEARCH_RESULTS = 10;

export type WatchMediaType = "movie" | "tv";

/** Which title, in which region. */
export interface WatchTarget {
  mediaType: WatchMediaType;
  tmdbId: number;
  region: string;
}

/** Thrown while cooling down and on HTTP/network failures. */
export class JustWatchUnavailableError extends Error {
  constructor(message: string) {
    super(`JustWatch unavailable: ${message}`);
    this.name = "JustWatchUnavailableError";
  }
}

let requestQueue: Promise<void> = Promise.resolve();
let blockedUntil = 0;

/** Test-only: forget any cool-down. */
export function resetJustWatchCooldown(): void {
  blockedUntil = 0;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function throttle(): Promise<void> {
  const next = requestQueue.then(() => delay(MIN_REQUEST_INTERVAL_MS));
  requestQueue = next;
  return next;
}

async function justWatchQuery<T>(
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  if (Date.now() < blockedUntil) {
    throw new JustWatchUnavailableError("cooling down");
  }
  await throttle();
  let res: Response;
  try {
    res = await fetch(JUSTWATCH_GRAPHQL_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    blockedUntil = Date.now() + JUSTWATCH_COOLDOWN_MS;
    throw new JustWatchUnavailableError(
      error instanceof Error ? error.message : String(error),
    );
  }
  if (!res.ok) {
    // Rate limits, blocks and outages alike: back off rather than retry.
    blockedUntil = Date.now() + JUSTWATCH_COOLDOWN_MS;
    throw new JustWatchUnavailableError(`HTTP ${res.status}`);
  }
  const body = (await res.json()) as {
    data?: T | null;
    errors?: { message?: string }[];
  };
  // A GraphQL error is about this query (a schema change, a bad argument),
  // not JustWatch's health, so it falls back without a cool-down.
  if (body.errors?.length || !body.data) {
    throw new Error(
      `JustWatch query failed: ${body.errors?.[0]?.message ?? "no data"}`,
    );
  }
  return body.data;
}

interface JwPackage {
  packageId: number;
  clearName: string;
  icon: string | null;
}

interface JwOffer {
  monetizationType: string;
  retailPriceValue: number | null;
  currency: string | null;
  standardWebURL: string | null;
  package: JwPackage | null;
}

interface JwContent {
  fullPath: string | null;
  externalIds: { tmdbId: string | null } | null;
}

/** A JustWatch movie or show with its offers in one country. */
export interface JustWatchTitle {
  id: string;
  objectType: string;
  content: JwContent | null;
  offers: JwOffer[];
}

const TITLE_FIELDS = `
  fragment TitleOffers on MovieOrShow {
    id
    objectType
    content(country: $country, language: $language) {
      fullPath
      externalIds { tmdbId }
    }
    offers(country: $country, platform: WEB) {
      monetizationType
      retailPriceValue
      currency
      standardWebURL
      package { packageId clearName icon(profile: S166) }
    }
  }`;

const NODE_QUERY = `
  query TitleById($id: ID!, $country: Country!, $language: Language!) {
    node(id: $id) { ...TitleOffers }
  }
  ${TITLE_FIELDS}`;

const SEARCH_QUERY = `
  query SearchTitles(
    $filter: TitleFilter!
    $country: Country!
    $language: Language!
    $first: Int!
  ) {
    popularTitles(country: $country, filter: $filter, first: $first) {
      edges {
        node {
          id
          objectType
          content(country: $country, language: $language) {
            externalIds { tmdbId }
          }
        }
      }
    }
  }`;

const OBJECT_TYPES: Record<WatchMediaType, string> = {
  movie: "MOVIE",
  tv: "SHOW",
};

function isTarget(
  title: Pick<JustWatchTitle, "objectType" | "content"> | null | undefined,
  target: WatchTarget,
): boolean {
  return (
    title?.objectType === OBJECT_TYPES[target.mediaType] &&
    title.content?.externalIds?.tmdbId === String(target.tmdbId)
  );
}

/**
 * The title by its JustWatch id, with offers in `target.region`. Null when
 * the id no longer names the target title (JustWatch answers any well-formed
 * id, with no offers).
 */
export async function fetchJustWatchTitle(
  id: string,
  target: WatchTarget,
): Promise<JustWatchTitle | null> {
  const data = await justWatchQuery<{ node: JustWatchTitle | null }>(
    NODE_QUERY,
    { id, country: target.region, language: LANGUAGE },
  );
  return isTarget(data.node, target) ? data.node : null;
}

/**
 * Searches JustWatch for `name` and keeps the result whose TMDB id is the
 * target's, then loads its offers. Null when JustWatch doesn't list it.
 */
export async function searchJustWatchTitle(
  name: string,
  target: WatchTarget,
): Promise<JustWatchTitle | null> {
  const data = await justWatchQuery<{
    popularTitles: {
      edges: { node: Pick<JustWatchTitle, "id" | "objectType" | "content"> }[];
    } | null;
  }>(SEARCH_QUERY, {
    filter: {
      searchQuery: name,
      objectTypes: [OBJECT_TYPES[target.mediaType]],
    },
    country: target.region,
    language: LANGUAGE,
    first: SEARCH_RESULTS,
  });
  const match = data.popularTitles?.edges.find((edge) =>
    isTarget(edge.node, target),
  );
  return match ? fetchJustWatchTitle(match.node.id, target) : null;
}

/** JustWatch monetization types we show. Cinema listings (Fandango and the
 *  like) are skipped: JustWatch lists them even for decades-old films. */
const OFFER_KINDS: Partial<Record<string, WatchOfferKind>> = {
  FLATRATE: "stream",
  FLATRATE_AND_BUY: "stream",
  FREE: "free",
  ADS: "ads",
  FAST: "ads",
  RENT: "rent",
  BUY: "buy",
};

function iconUrl(icon: string | null): string | null {
  return icon
    ? `${JUSTWATCH_IMAGE_BASE}${icon.replace("{format}", "webp")}`
    : null;
}

export function justWatchAvailability(
  title: JustWatchTitle,
  region: string,
): WatchAvailability {
  // A show's offers aggregate its seasons, and the price doesn't say how
  // many it covers, so only films show one.
  const isMovie = title.objectType === OBJECT_TYPES.movie;
  const entries: WatchEntry[] = [];
  for (const offer of title.offers) {
    const kind = OFFER_KINDS[offer.monetizationType];
    if (!kind || !offer.package) continue;
    const priced = isMovie && (kind === "rent" || kind === "buy");
    entries.push({
      providerId: offer.package.packageId,
      name: offer.package.clearName,
      logoUrl: iconUrl(offer.package.icon),
      url: offer.standardWebURL,
      kind,
      price: priced ? offer.retailPriceValue : null,
      currency: priced ? offer.currency : null,
    });
  }
  return {
    region,
    source: "justwatch",
    link: title.content?.fullPath
      ? `${JUSTWATCH_SITE}${title.content.fullPath}`
      : null,
    providers: groupWatchOffers(entries),
  };
}
