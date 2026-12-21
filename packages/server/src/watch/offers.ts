import {
  WATCH_OFFER_KINDS,
  type WatchOfferKind,
  type WatchProvider,
} from "@tsundo/shared";

/** One raw offer as a source lists it: a provider, a way to watch, maybe a
 *  price. Sources list one per quality (SD/HD/4K), so several entries can
 *  share a provider and kind. */
export interface WatchEntry {
  providerId: number;
  name: string;
  logoUrl: string | null;
  url: string | null;
  kind: WatchOfferKind;
  price: number | null;
  currency: string | null;
}

const kindRank = (kind: WatchOfferKind) => WATCH_OFFER_KINDS.indexOf(kind);

/**
 * Folds raw offers into one provider each, with one offer per kind at its
 * lowest price. A provider's link is the one from its first kind, and
 * providers sort by that kind, then its price, then the source's order.
 */
export function groupWatchOffers(
  entries: readonly WatchEntry[],
): WatchProvider[] {
  const groups = new Map<
    number,
    {
      provider: WatchProvider;
      order: number;
      urls: Map<WatchOfferKind, string>;
    }
  >();
  entries.forEach((entry, order) => {
    let group = groups.get(entry.providerId);
    if (!group) {
      group = {
        provider: {
          id: entry.providerId,
          name: entry.name,
          logoUrl: entry.logoUrl,
          url: null,
          offers: [],
        },
        order,
        urls: new Map(),
      };
      groups.set(entry.providerId, group);
    }
    if (entry.url && !group.urls.has(entry.kind)) {
      group.urls.set(entry.kind, entry.url);
    }
    const offer = group.provider.offers.find((o) => o.kind === entry.kind);
    if (!offer) {
      group.provider.offers.push({
        kind: entry.kind,
        price: entry.price,
        currency: entry.price === null ? null : entry.currency,
      });
    } else if (
      entry.price !== null &&
      (offer.price === null || entry.price < offer.price)
    ) {
      offer.price = entry.price;
      offer.currency = entry.currency;
    }
  });

  const grouped = [...groups.values()];
  for (const { provider, urls } of grouped) {
    provider.offers.sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
    provider.url =
      urls.get(provider.offers[0]!.kind) ?? urls.values().next().value ?? null;
  }
  return grouped
    .sort((a, b) => {
      const first = a.provider.offers[0]!;
      const second = b.provider.offers[0]!;
      return (
        kindRank(first.kind) - kindRank(second.kind) ||
        (first.price ?? 0) - (second.price ?? 0) ||
        a.order - b.order
      );
    })
    .map((group) => group.provider);
}
