import type { LibraryItem, MediaType } from "@tsundo/shared";
import type { RxDocument } from "rxdb";
import { useEffect, useState } from "react";
import { gameImageUrl, tmdbImageUrl } from "../../images";
import type { BookCardDoc } from "../../db/bookCards";
import type { TsundoDatabase } from "../../db/database";
import type { GameCardDoc } from "../../db/gameCards";
import type { MovieCardDoc } from "../../db/movieCards";
import type { TvCardDoc } from "../../db/tvCards";
import { subscribeCardCaches, type CardMeta } from "../../db/cardCache";

/** Any card-cache doc a library item might have metadata for. All four
 *  share the `${mediaType}:${sourceId}` id convention, so they can live in
 *  one map keyed by `LibraryItem.id`/`doc.id`. */
export type { CardMeta } from "../../db/cardCache";

/** Replaces every entry under `prefix` (a media type's `"<type>:"` id
 *  namespace) with a fresh snapshot from that type's collection, leaving
 *  the other three media types' entries untouched — immutable counterpart
 *  of `Library.tsx`'s `mergeCards`. */
function replacePrefix(
  prev: Map<string, CardMeta>,
  prefix: string,
  found: readonly CardMeta[],
): Map<string, CardMeta> {
  const next = new Map(prev);
  for (const key of next.keys()) {
    if (key.startsWith(prefix)) next.delete(key);
  }
  for (const doc of found) next.set(doc.id, doc);
  return next;
}

/** Last-known snapshot, so a remount (e.g. back from a detail page) paints
 *  the previous view on its first frame instead of flashing empty while the
 *  RxDB subscriptions reconnect. Same idea as Home's cache in
 *  `library/useLibraryData.ts`, which only holds unfinished items. */
let cachedItems: RxDocument<LibraryItem>[] = [];
let cachedCards: Map<string, CardMeta> = new Map();
/** The database the snapshot came from. Each user's shelf and the guest one live in
 *  separate databases, so a sign-out must never paint a user's items. */
let cachedDb: TsundoDatabase | null = null;

function resetSnapshotFor(db: TsundoDatabase): void {
  if (cachedDb === db) return;
  cachedDb = db;
  cachedItems = [];
  cachedCards = new Map();
}

/** Subscribes to every `library_items` doc plus the four local-only card
 *  caches and exposes a merged, reactive view. Screens that need the whole
 *  library (logbook, calendar, lists, recommendations) share this hook
 *  instead of duplicating subscriptions. */
export function useLibraryData(db: TsundoDatabase): {
  items: RxDocument<LibraryItem>[];
  cards: Map<string, CardMeta>;
} {
  resetSnapshotFor(db);
  const [items, setItems] = useState<RxDocument<LibraryItem>[]>(cachedItems);
  const [cards, setCards] = useState<Map<string, CardMeta>>(cachedCards);

  useEffect(() => {
    const sub = db.library_items.find().$.subscribe((found) => {
      cachedItems = [...found];
      setItems(cachedItems);
    });
    return () => sub.unsubscribe();
  }, [db]);

  const idsKey = items
    .map((item) => item.id)
    .sort()
    .join(",");
  useEffect(
    () =>
      subscribeCardCaches(
        db,
        idsKey ? idsKey.split(",") : [],
        (prefix, found) => {
          cachedCards = replacePrefix(cachedCards, prefix, found);
          setCards(cachedCards);
        },
      ),
    [db, idsKey],
  );

  return { items, cards };
}

/** Best-known display name for an item: its cached card's, else the title
 *  snapshot the item carries (which arrives with the item, before any
 *  card), else, for an item nobody could title yet, its raw source id. */
export function cardName(
  item: Pick<LibraryItem, "sourceId" | "title">,
  card: CardMeta | undefined,
): string {
  return card?.name || item.title || item.sourceId;
}

/** Cover image URL for a card, or null when unknown/uncached — mirrors the
 *  per-medium branches in `Library.tsx`'s `LibraryItemCard`. */
export function cardCover(
  mediaType: MediaType,
  card: CardMeta | undefined,
): string | null {
  switch (mediaType) {
    case "game": {
      const c = card as GameCardDoc | undefined;
      return c?.coverImageId
        ? gameImageUrl("t_cover_big", c.coverImageId)
        : null;
    }
    case "book": {
      const c = card as BookCardDoc | undefined;
      return c?.coverUrl ?? null;
    }
    case "movie":
    case "tv": {
      const c = card as MovieCardDoc | TvCardDoc | undefined;
      return c?.posterPath ? tmdbImageUrl(c.posterPath, "w342") : null;
    }
  }
}

/** Detail route for an item, or null when unlinkable (games need a slug
 *  from the card cache; other media route by sourceId directly). */
export function detailHref(
  item: { mediaType: MediaType; sourceId: string },
  card: CardMeta | undefined,
): string | null {
  switch (item.mediaType) {
    case "game": {
      const slug = (card as GameCardDoc | undefined)?.slug;
      return slug ? `/games/${encodeURIComponent(slug)}` : null;
    }
    case "movie":
      return `/movies/${encodeURIComponent(item.sourceId)}`;
    case "tv":
      return `/tv/${encodeURIComponent(item.sourceId)}`;
    case "book":
      return `/books/${encodeURIComponent(item.sourceId)}`;
  }
}
